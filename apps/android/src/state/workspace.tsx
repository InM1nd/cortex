import { projectDisplayName } from "@cortex/core";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { cacheProjects, getCachedProjects } from "../lib/db";
import {
  addProject as insertProject,
  fetchOpenCaptures,
  listProjects,
  renameProject as updateProjectTitle,
  type CaptureRow,
  type ProjectRow,
} from "../lib/notes";
import { errorMessage } from "../lib/outboxSync";
import { countProposed, createDebouncer, REALTIME_DEBOUNCE_MS, upsertProject } from "../lib/workspace";
import { useApp } from "./app";

interface WorkspaceValue {
  /** Open captures: queued, transcribing, triaging, proposed (ready for review), failed. */
  captures: CaptureRow[];
  proposedCount: number;
  inboxError: string | null;
  reloadCaptures(): Promise<void>;
  projects: ProjectRow[];
  /** Display name for a project key (title when it is a real name, else the repo name). */
  projectName(key: string | null): string;
  addProject(key: string, title: string): Promise<ProjectRow>;
  renameProject(key: string, title: string): Promise<ProjectRow>;
  reloadProjects(): Promise<void>;
  /** Bumps on realtime changes to notes/attachments/promotions and after local note mutations; views reload what they show. */
  notesVersion: number;
  bumpNotesVersion(): void;
  reloadAll(): Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

const OFFLINE_INBOX = "Offline: Review will refresh when you're back online";
const EXPIRED_INBOX = "Session expired: sign in to refresh Review";

/**
 * Live state shared by the tabs and the note screen. One realtime channel while signed in;
 * offline or with an expired session it keeps the last data (projects fall back to the SQLite cache).
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { client, session, access, online, syncedVersion } = useApp();
  const active = client !== null && access.allowed;
  const userId = session?.user.id ?? null;
  const [captures, setCaptures] = useState<CaptureRow[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [notesVersion, setNotesVersion] = useState(0);

  const bumpNotesVersion = useCallback(() => setNotesVersion((v) => v + 1), []);

  const reloadCaptures = useCallback(async () => {
    if (!client || !access.allowed) return;
    if (!userId) {
      setInboxError(online ? EXPIRED_INBOX : OFFLINE_INBOX);
      return;
    }
    try {
      setCaptures(await fetchOpenCaptures(client));
      setInboxError(null);
    } catch (e) {
      setInboxError(online ? errorMessage(e) : OFFLINE_INBOX);
    }
  }, [client, access.allowed, userId, online]);

  const reloadProjects = useCallback(async () => {
    if (!client || !access.allowed) return;
    try {
      // Without a session RLS returns nothing; never overwrite the cache with that.
      if (!userId || !online) throw new Error("offline");
      const rows = await listProjects(client);
      setProjects(rows);
      await cacheProjects(rows);
    } catch {
      setProjects(await getCachedProjects());
    }
  }, [client, access.allowed, userId, online]);

  const reloadAll = useCallback(async () => {
    await Promise.all([reloadCaptures(), reloadProjects()]);
    bumpNotesVersion();
  }, [reloadCaptures, reloadProjects, bumpNotesVersion]);

  // Effects below fire on specific transitions, not on every callback identity change.
  const latest = useRef({ reloadAll, reloadCaptures, reloadProjects });
  useEffect(() => {
    latest.current = { reloadAll, reloadCaptures, reloadProjects };
  });

  // Initial load, account switch, and the session becoming available.
  useEffect(() => {
    if (active) {
      void latest.current.reloadAll();
    } else {
      setCaptures([]);
      setProjects([]);
      setInboxError(null);
    }
  }, [active, userId]);

  const wasOnline = useRef(online);
  useEffect(() => {
    if (active && online && !wasOnline.current) void latest.current.reloadAll();
    wasOnline.current = online;
  }, [active, online]);

  useEffect(() => {
    if (!active) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void latest.current.reloadAll();
    });
    return () => subscription.remove();
  }, [active]);

  // The outbox just uploaded captures: show them without waiting for realtime.
  useEffect(() => {
    if (syncedVersion > 0) void latest.current.reloadCaptures();
  }, [syncedVersion]);

  useEffect(() => {
    if (!client || !userId) return;
    const debouncer = createDebouncer(REALTIME_DEBOUNCE_MS);
    const on = (key: string, fn: () => void) => () => debouncer.schedule(key, fn);
    const captures = on("captures", () => void latest.current.reloadCaptures());
    const notes = on("notes", bumpNotesVersion);
    const projects = on("projects", () => void latest.current.reloadProjects());
    const channel = client
      .channel("android-workspace")
      .on("postgres_changes", { event: "*", schema: "public", table: "captures" }, captures)
      .on("postgres_changes", { event: "*", schema: "public", table: "notes" }, notes)
      .on("postgres_changes", { event: "*", schema: "public", table: "attachments" }, notes)
      .on("postgres_changes", { event: "*", schema: "public", table: "promotions" }, notes)
      .on("postgres_changes", { event: "*", schema: "public", table: "projects" }, projects)
      .subscribe();
    return () => {
      debouncer.cancel();
      void client.removeChannel(channel);
    };
  }, [client, userId, bumpNotesVersion]);

  const addProject = useCallback(
    async (key: string, title: string) => {
      if (!client) throw new Error("Not connected to a server");
      const created = await insertProject(client, key, title);
      setProjects((list) => upsertProject(list, created));
      return created;
    },
    [client],
  );

  const renameProject = useCallback(
    async (key: string, title: string) => {
      if (!client) throw new Error("Not connected to a server");
      const renamed = await updateProjectTitle(client, key, title);
      setProjects((list) => upsertProject(list, renamed));
      return renamed;
    },
    [client],
  );

  const proposedCount = useMemo(() => countProposed(captures), [captures]);
  const projectName = useMemo(() => {
    const titles = new Map(projects.map((p) => [p.key, p.title]));
    return (key: string | null) => projectDisplayName(key, key === null ? null : titles.get(key));
  }, [projects]);
  const value = useMemo<WorkspaceValue>(
    () => ({
      captures,
      proposedCount,
      inboxError,
      reloadCaptures,
      projects,
      projectName,
      addProject,
      renameProject,
      reloadProjects,
      notesVersion,
      bumpNotesVersion,
      reloadAll,
    }),
    [captures, proposedCount, inboxError, reloadCaptures, projects, projectName, addProject, renameProject, reloadProjects, notesVersion, bumpNotesVersion, reloadAll],
  );
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace outside WorkspaceProvider");
  return value;
}
