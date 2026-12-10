import { projectDisplayName } from "@cortex/core";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  addProject as insertProject,
  renameProject as updateProjectTitle,
  cachedIndex,
  countHarvestDrafts,
  fetchNoteIndex,
  fetchOpenCaptures,
  listLinks,
  listProjects,
  type CaptureRow,
  type LinkRow,
  type NoteIndexRow,
  type ProjectRow,
} from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { useClient } from "./app.tsx";

interface WorkspaceValue {
  projects: ProjectRow[];
  /** Display name for a project key (title when it is a real name, else the repo name). */
  projectName(key: string | null): string;
  addProject(key: string, title: string): Promise<ProjectRow>;
  renameProject(key: string, title: string): Promise<void>;
  index: NoteIndexRow[];
  links: LinkRow[];
  captures: CaptureRow[];
  harvestCount: number;
  /** Bumps on every realtime change to notes; views reload what they show. */
  notesVersion: number;
  error: string | null;
  reload(): Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

/** One realtime channel (tables in the `supabase_realtime` publication); bursts coalesce into one reload. */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [index, setIndex] = useState<NoteIndexRow[]>(() => cachedIndex());
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [captures, setCaptures] = useState<CaptureRow[]>([]);
  const [harvestCount, setHarvestCount] = useState(0);
  const [notesVersion, setNotesVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const loadCaptures = useCallback(async () => setCaptures(await fetchOpenCaptures(client)), [client]);
  const loadNotes = useCallback(async () => {
    const [nextIndex, nextLinks, count] = await Promise.all([fetchNoteIndex(client), listLinks(client), countHarvestDrafts(client)]);
    setIndex(nextIndex);
    setLinks(nextLinks);
    setHarvestCount(count);
    setNotesVersion((v) => v + 1);
  }, [client]);
  const loadProjects = useCallback(async () => setProjects(await listProjects(client)), [client]);

  const reload = useCallback(async () => {
    try {
      await Promise.all([loadCaptures(), loadNotes(), loadProjects()]);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [loadCaptures, loadNotes, loadProjects]);

  useEffect(() => {
    let cancelled = false;
    let loaded = false;
    const debounced = (key: string, fn: () => Promise<void>) => () => {
      clearTimeout(timers.current[key]);
      timers.current[key] = setTimeout(() => void fn().catch((e: unknown) => setError(errorMessage(e))), 400);
    };
    const channel = client
      .channel("mac-workspace")
      .on("postgres_changes", { event: "*", schema: "public", table: "captures" }, debounced("captures", loadCaptures))
      .on("postgres_changes", { event: "*", schema: "public", table: "notes" }, debounced("notes", loadNotes))
      .on("postgres_changes", { event: "*", schema: "public", table: "attachments" }, debounced("notes", loadNotes))
      .on("postgres_changes", { event: "*", schema: "public", table: "promotions" }, debounced("notes", loadNotes))
      .on("postgres_changes", { event: "*", schema: "public", table: "projects" }, debounced("projects", loadProjects))
      // Subscribe before the snapshot: changes landing between fetch and subscribe would be lost.
      // Every (re)SUBSCRIBED refetches to cover a disconnect gap; a failing channel (retried by
      // realtime) still loads once so the app never stays on the cached index. CLOSED is cleanup.
      .subscribe((status) => {
        if (cancelled) return;
        if (status === "SUBSCRIBED" || (!loaded && (status === "CHANNEL_ERROR" || status === "TIMED_OUT"))) {
          loaded = true;
          void reload();
        }
      });
    const pending = timers.current;
    return () => {
      cancelled = true;
      for (const timer of Object.values(pending)) clearTimeout(timer);
      void client.removeChannel(channel);
    };
  }, [client, reload, loadCaptures, loadNotes, loadProjects]);

  const addProject = useCallback(
    async (key: string, title: string) => {
      const created = await insertProject(client, key, title);
      setProjects((list) => [...list.filter((p) => p.key !== created.key), created].sort((a, b) => a.key.localeCompare(b.key)));
      return created;
    },
    [client],
  );

  const renameProject = useCallback(
    async (key: string, title: string) => {
      const updated = await updateProjectTitle(client, key, title);
      setProjects((list) => list.map((p) => (p.key === updated.key ? updated : p)));
    },
    [client],
  );

  const projectName = useMemo(() => {
    const titles = new Map(projects.map((p) => [p.key, p.title]));
    return (key: string | null) => projectDisplayName(key, key === null ? null : titles.get(key));
  }, [projects]);

  return (
    <WorkspaceContext.Provider value={{ projects, projectName, addProject, renameProject, index, links, captures, harvestCount, notesVersion, error, reload }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace outside WorkspaceProvider");
  return value;
}
