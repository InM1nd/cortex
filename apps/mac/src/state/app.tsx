import type { Session } from "@supabase/supabase-js";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clearAccountData } from "../lib/accountData.ts";
import { captureAccess, lastSignedInUserId, rememberUser, signOut as authSignOut, type CaptureAccess } from "../lib/auth.ts";
import { loadConnection, saveConnection, type ConnectionConfig } from "../lib/config.ts";
import { nextWakeDelayMs, type FlushResult, type LocalCapture, type OutboxSyncEngine } from "../lib/outbox.ts";
import { clientRef, getOutboxEngine } from "../lib/outboxRuntime.ts";
import { createCortexClient, type CortexClient } from "../lib/supabase.ts";
import { OUTBOX_CHANGED_EVENT, onTauriEvent } from "../lib/tauriBridge.ts";

interface AppContextValue {
  ready: boolean;
  config: ConnectionConfig | null;
  client: CortexClient | null;
  session: Session | null;
  access: CaptureAccess;
  online: boolean;
  outbox: LocalCapture[];
  engine: OutboxSyncEngine | null;
  outboxError: string | null;
  setConnection(config: ConnectionConfig): void;
  syncNow(): Promise<FlushResult | null>;
  signOut(): Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

const SAFETY_INTERVAL_MS = 60_000;

export function AppProvider({ children, flushOwner = true }: { children: ReactNode; flushOwner?: boolean }) {
  const [config, setConfig] = useState<ConnectionConfig | null>(() => loadConnection());
  const client = useMemo(() => (config ? createCortexClient(config) : null), [config]);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [lastUser, setLastUser] = useState<string | null>(() => lastSignedInUserId());
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [engine, setEngine] = useState<OutboxSyncEngine | null>(null);
  const [outboxError, setOutboxError] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<LocalCapture[]>([]);
  const wakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  clientRef.current = client;

  useEffect(() => {
    let cancelled = false;
    getOutboxEngine().then(
      (created) => {
        if (!cancelled) setEngine(created);
      },
      (error: unknown) => {
        if (!cancelled) setOutboxError(`Local queue unavailable: ${error instanceof Error ? error.message : String(error)}`);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!client) {
      setSession(null);
      setAuthReady(true);
      return;
    }
    setAuthReady(false);
    void client.auth
      .getSession()
      .then(({ data }) => setSession(data.session))
      .catch(() => setSession(null))
      .finally(() => setAuthReady(true));
    const { data } = client.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      // Never forget the user here: a failed refresh offline also emits a null session.
      if (next) {
        // Another account on this Mac: drop the previous one's cached notes and drafts first.
        const previous = lastSignedInUserId();
        if (previous && previous !== next.user.id) clearAccountData();
        rememberUser(next.user.id);
        setLastUser(next.user.id);
      }
    });
    return () => data.subscription.unsubscribe();
  }, [client]);

  const refreshOutbox = useCallback(async () => {
    if (engine) setOutbox(await engine.list());
  }, [engine]);

  const scheduleWake = useCallback(async () => {
    if (!engine) return;
    if (wakeTimer.current) clearTimeout(wakeTimer.current);
    const delay = nextWakeDelayMs(await engine.list(), new Date());
    if (delay === null) return;
    wakeTimer.current = setTimeout(() => {
      void engine.flush().then(scheduleWake);
    }, delay);
  }, [engine]);

  const syncNow = useCallback(async () => {
    if (!engine) return null;
    const result = await engine.flush({ force: true });
    await scheduleWake();
    return result;
  }, [engine, scheduleWake]);

  useEffect(() => {
    if (!engine) return;
    void refreshOutbox();
    return engine.subscribe(() => void refreshOutbox());
  }, [engine, refreshOutbox]);

  // Flush triggers: start, sign-in, back online, focus, capture from the spotlight, safety interval.
  useEffect(() => {
    if (!engine || !flushOwner) return;
    const flush = () => void engine.flush().then(scheduleWake);
    const goOnline = () => {
      setOnline(true);
      void syncNow();
    };
    const goOffline = () => setOnline(false);
    const onVisible = () => {
      if (document.visibilityState === "visible") flush();
    };
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    window.addEventListener("focus", flush);
    document.addEventListener("visibilitychange", onVisible);
    const interval = setInterval(flush, SAFETY_INTERVAL_MS);
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void onTauriEvent(OUTBOX_CHANGED_EVENT, () => {
      void refreshOutbox();
      void syncNow();
    }).then((off) => {
      if (disposed) off();
      else unlisten = off;
    });
    flush();
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("focus", flush);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
      if (wakeTimer.current) clearTimeout(wakeTimer.current);
    };
  }, [engine, flushOwner, refreshOutbox, scheduleWake, syncNow]);

  useEffect(() => {
    if (session && engine && flushOwner) void syncNow();
  }, [session, engine, flushOwner, syncNow]);

  const setConnection = useCallback((next: ConnectionConfig) => {
    // Another server = another dataset: never show its notes from the old server's cache.
    if (loadConnection()?.url !== next.url) clearAccountData();
    saveConnection(next);
    setConfig(next);
  }, []);

  const signOut = useCallback(async () => {
    clearAccountData(); // First: a failed network call must not leave the cache behind.
    await authSignOut(client);
    setLastUser(null);
    setSession(null);
  }, [client]);

  const value: AppContextValue = {
    ready: authReady && (engine !== null || outboxError !== null),
    config,
    client,
    session,
    access: captureAccess(session, lastUser),
    online,
    outbox,
    engine,
    outboxError,
    setConnection,
    syncNow,
    signOut,
  };
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp outside AppProvider");
  return value;
}

/** Only for screens rendered behind the session gate. */
export function useClient(): CortexClient {
  const { client } = useApp();
  if (!client) throw new Error("no Supabase client");
  return client;
}

export function useUserId(): string {
  const { session } = useApp();
  if (!session) throw new Error("no session");
  return session.user.id;
}
