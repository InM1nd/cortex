import { drainReviewQueue, projectDisplayName } from "@cortex/core";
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
import { cacheCaptures, cachedCaptures, reviewStore, supabaseReviewRemote, type MacReviewJob } from "../lib/reviewQueue.ts";
import { useClient } from "./app.tsx";

interface WorkspaceValue {
  projects: ProjectRow[];
  /** Display name for a project key (title when it is a real name, else the repo name). */
  projectName(key: string | null): string;
  addProject(key: string, title: string): Promise<ProjectRow>;
  renameProject(key: string, title: string): Promise<void>;
  index: NoteIndexRow[];
  links: LinkRow[];
  /** Open captures, minus those with a review decision waiting in the queue. */
  captures: CaptureRow[];
  /** Review decisions made while the server was unreachable; replayed when it answers again. */
  reviewJobs: MacReviewJob[];
  queueReview(job: Pick<MacReviewJob, "captureId" | "title" | "decision">): Promise<void>;
  retryReview(captureId: string): Promise<void>;
  dropReview(captureId: string): Promise<void>;
  harvestCount: number;
  /** Bumps on every realtime change to notes; views reload what they show. */
  notesVersion: number;
  error: string | null;
  reload(): Promise<void>;
}

const REVIEW_RETRY_MS = 30_000;

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

/** One realtime channel (tables in the `supabase_realtime` publication); bursts coalesce into one reload. */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [index, setIndex] = useState<NoteIndexRow[]>(() => cachedIndex());
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [captures, setCaptures] = useState<CaptureRow[]>(() => cachedCaptures());
  const queue = useMemo(() => reviewStore(), []);
  const [reviewJobs, setReviewJobs] = useState<MacReviewJob[]>(() => queue.listNow());
  const [harvestCount, setHarvestCount] = useState(0);
  const [notesVersion, setNotesVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const loadCaptures = useCallback(async () => {
    const rows = await fetchOpenCaptures(client);
    cacheCaptures(rows);
    setCaptures(rows);
  }, [client]);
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

  // One drain at a time; a decision queued meanwhile triggers another pass.
  const draining = useRef<Promise<void> | null>(null);
  const drainAgain = useRef(false);
  const drainReviews = useCallback((): Promise<void> => {
    if (draining.current) {
      drainAgain.current = true;
      return draining.current;
    }
    draining.current = (async () => {
      try {
        let changed = false;
        let offline = false;
        do {
          drainAgain.current = false;
          const result = await drainReviewQueue(queue, supabaseReviewRemote(client));
          changed ||= result.applied + result.skipped > 0;
          offline = result.offline;
          setReviewJobs(queue.listNow());
        } while (drainAgain.current && !offline);
        if (changed) await reload();
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        draining.current = null;
      }
    })();
    return draining.current;
  }, [client, queue, reload]);

  const queueReview = useCallback(
    async (job: Pick<MacReviewJob, "captureId" | "title" | "decision">) => {
      await queue.put({ ...job, queuedAt: new Date().toISOString(), error: null });
      setReviewJobs(queue.listNow());
      void drainReviews();
    },
    [queue, drainReviews],
  );
  const retryReview = useCallback(
    async (captureId: string) => {
      const job = queue.listNow().find((j) => j.captureId === captureId);
      if (job) await queue.put({ ...job, error: null });
      setReviewJobs(queue.listNow());
      void drainReviews();
    },
    [queue, drainReviews],
  );
  const dropReview = useCallback(
    async (captureId: string) => {
      await queue.remove(captureId);
      setReviewJobs(queue.listNow());
    },
    [queue],
  );

  // Drain on start, focus and network changes; while something waits, poll too: "online" never fires
  // when only the home PC comes back.
  useEffect(() => {
    void drainReviews();
    const drain = () => void drainReviews();
    window.addEventListener("focus", drain);
    window.addEventListener("online", drain);
    return () => {
      window.removeEventListener("focus", drain);
      window.removeEventListener("online", drain);
    };
  }, [drainReviews]);
  const waiting = reviewJobs.some((job) => job.error === null);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void drainReviews(), REVIEW_RETRY_MS);
    return () => clearInterval(timer);
  }, [waiting, drainReviews]);

  const openCaptures = useMemo(() => {
    const queued = new Set(reviewJobs.map((job) => job.captureId));
    return captures.filter((capture) => !queued.has(capture.id));
  }, [captures, reviewJobs]);

  useEffect(() => {
    void reload();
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
      .subscribe();
    const pending = timers.current;
    return () => {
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
    <WorkspaceContext.Provider
      value={{
        projects,
        projectName,
        addProject,
        renameProject,
        index,
        links,
        captures: openCaptures,
        reviewJobs,
        queueReview,
        retryReview,
        dropReview,
        harvestCount,
        notesVersion,
        error,
        reload,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace outside WorkspaceProvider");
  return value;
}
