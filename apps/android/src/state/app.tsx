import NetInfo from "@react-native-community/netinfo";
import type { Session } from "@supabase/supabase-js";
import * as Crypto from "expo-crypto";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { loadConnection, saveConnection, type ConnectionConfig } from "../lib/config";
import { captureAccess, lastSignedInUserId, onSignedIn, signOutAndWipe, type CaptureAccess } from "../lib/account";
import { demo, type NetworkState } from "../dev/demo";
import { accountCache, sqliteOutboxStore } from "../lib/db";
import { localFiles } from "../lib/files";
import { OutboxSyncEngine, type FlushResult, type LocalCapture } from "../lib/outboxSync";
import { createSupabaseRemote } from "../lib/remote";
import { resetProjectStyles } from "../lib/projectStyle";
import { secureStore } from "../lib/secureStore";
import { isSyncing } from "../lib/workspace";
import { createCortexClient, type CortexClient } from "../lib/supabase";

interface AppContextValue {
  ready: boolean;
  config: ConnectionConfig | null;
  client: CortexClient | null;
  session: Session | null;
  /** Who captures are queued for: the session user, else the last signed-in user (offline). */
  access: CaptureAccess;
  online: boolean;
  outbox: LocalCapture[];
  /** True while the outbox is uploading a capture ("Syncing…"). */
  syncing: boolean;
  /** Bumps whenever a flush uploads at least one capture, so the Inbox can refresh right away. */
  syncedVersion: number;
  engine: OutboxSyncEngine;
  setConnection(config: ConnectionConfig): Promise<void>;
  syncNow(): Promise<FlushResult>;
  /** Signs out and wipes this account's local read cache. */
  signOut(): Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

// One engine per process; the remote reads whichever client is current.
const clientRef: { current: CortexClient | null } = { current: null };
const ownerRef: { current: string | null } = { current: null };
const engine = new OutboxSyncEngine({
  owner: () => ownerRef.current,
  store: sqliteOutboxStore,
  remote: createSupabaseRemote(() => clientRef.current),
  files: localFiles,
  uuid: () => Crypto.randomUUID(),
  random: Math.random,
});
demo?.attachEngine(engine);

export function AppProvider({ children }: { children: ReactNode }) {
  const [configLoaded, setConfigLoaded] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [config, setConfig] = useState<ConnectionConfig | null>(null);
  const [client, setClient] = useState<CortexClient | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [lastUserId, setLastUserId] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [allOutbox, setOutbox] = useState<LocalCapture[]>([]);
  const [syncedVersion, setSyncedVersion] = useState(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshOutbox = useCallback(async () => {
    setOutbox(await sqliteOutboxStore.list());
  }, []);

  const noteSynced = useCallback((result: FlushResult) => {
    if (result.synced > 0) setSyncedVersion((v) => v + 1);
    return result;
  }, []);

  const scheduleRetry = useCallback(async () => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    const next = (await sqliteOutboxStore.list())
      .filter((item) => item.state === "pending" && item.next_attempt_at)
      .map((item) => Date.parse(item.next_attempt_at ?? ""))
      .sort((a, b) => a - b)[0];
    if (next === undefined) return;
    retryTimer.current = setTimeout(() => {
      void engine.flush().then(noteSynced).then(scheduleRetry);
    }, Math.max(1_000, next - Date.now()));
  }, [noteSynced]);

  const syncNow = useCallback(async () => {
    const result = noteSynced(await engine.flush({ force: true }));
    await scheduleRetry();
    return result;
  }, [noteSynced, scheduleRetry]);

  const autoSync = useCallback(() => {
    void engine.flush().then(noteSynced).then(scheduleRetry);
  }, [noteSynced, scheduleRetry]);

  const applyConfig = useCallback((next: ConnectionConfig | null) => {
    const nextClient = next ? createCortexClient(next) : null;
    clientRef.current = nextClient;
    setConfig(next);
    setClient(nextClient);
    setSession(null);
    setAuthReady(nextClient === null);
  }, []);

  useEffect(() => {
    const unsubscribe = engine.subscribe(() => void refreshOutbox());
    void (async () => {
      const remembered = await lastSignedInUserId(secureStore);
      accountCache.setUser(remembered);
      ownerRef.current = remembered;
      setLastUserId(remembered);
      await engine.recover();
      await refreshOutbox();
      applyConfig(demo ? demo.connection : await loadConnection());
      setConfigLoaded(true);
    })();
    return unsubscribe;
  }, [applyConfig, refreshOutbox]);

  useEffect(() => {
    if (!client) return;
    let active = true;
    const adopt = async (next: Session | null) => {
      if (next) {
        await onSignedIn(secureStore, accountCache, next.user.id);
        ownerRef.current = next.user.id;
        setLastUserId(next.user.id);
      }
      setSession(next);
    };
    void client.auth
      .getSession()
      .then(({ data }) => (active ? adopt(data.session) : undefined))
      .catch(() => undefined)
      .finally(() => active && setAuthReady(true));
    const { data } = client.auth.onAuthStateChange((_event, next) => {
      void adopt(next).then(() => next && autoSync());
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [client, autoSync]);

  useEffect(() => {
    let wasOnline = true;
    const handle = (state: NetworkState) => {
      const isOnline = state.isConnected === true && state.isInternetReachable !== false;
      setOnline(isOnline);
      if (isOnline && !wasOnline) autoSync();
      wasOnline = isOnline;
    };
    return demo ? demo.addNetworkListener(handle) : NetInfo.addEventListener(handle);
  }, [autoSync]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void client?.auth.startAutoRefresh();
        autoSync();
      } else {
        void client?.auth.stopAutoRefresh();
      }
    });
    return () => subscription.remove();
  }, [client, autoSync]);

  const setConnection = useCallback(
    async (next: ConnectionConfig) => {
      await saveConnection(next);
      applyConfig(next);
    },
    [applyConfig],
  );

  const signOut = useCallback(async () => {
    ownerRef.current = null;
    setLastUserId(null);
    // Local scope, like Mac: a global sign-out would revoke the user's other devices too.
    await signOutAndWipe(secureStore, accountCache, async () => client?.auth.signOut({ scope: "local" }));
    await resetProjectStyles();
    setSession(null);
  }, [client]);

  const sessionUserId = session?.user.id ?? null;
  const access = useMemo(() => captureAccess(sessionUserId, lastUserId), [sessionUserId, lastUserId]);
  // Another account's unsent captures stay queued for it but are never shown here.
  const outbox = useMemo(
    () => allOutbox.filter((item) => item.owner_id === null || item.owner_id === access.ownerId),
    [allOutbox, access.ownerId],
  );

  const syncing = useMemo(() => isSyncing(outbox), [outbox]);

  const ready = configLoaded && authReady;
  const value = useMemo<AppContextValue>(
    () => ({ ready, config, client, session, access, online, outbox, syncing, syncedVersion, engine, setConnection, syncNow, signOut }),
    [ready, config, client, session, access, online, outbox, syncing, syncedVersion, setConnection, syncNow, signOut],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp outside AppProvider");
  return value;
}

/** Signed-in client for screens behind the auth gate. */
export function useClient(): CortexClient {
  const { client } = useApp();
  if (!client) throw new Error("no Supabase client");
  return client;
}
