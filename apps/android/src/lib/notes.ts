import { z } from "zod";
import {
  SHARED_PROJECT_KEY,
  SearchNoteResultSchema,
  type NoteReuseStatus,
  type NoteStatus,
  type NoteType,
  type PromotionStatus,
  type Tables,
  type TablesUpdate,
} from "@cortex/core";
import type { CortexClient } from "./supabase";
import { UNIQUE_VIOLATION, type AcceptApi } from "./accept";
import { promotionTargets, type EnvironmentRow, type PromotionTargets } from "./promotion";
import { OPEN_CAPTURE_STATUSES } from "./workspace";

/** Notes-screen project filter for unassigned notes; applied client-side (server filter is "all"). */
export const NO_PROJECT_FILTER = "_none";

export interface FeedFilter {
  query: string;
  /** null = all projects */
  project: string | null;
  type: NoteType | null;
  includeArchived: boolean;
  /** A lens over finished work; unset is the live feed, which hides done notes. */
  lifecycle?: NoteLifecycle | null;
}

/** done: completed notes (project history) · proven: reusable artifacts · review: done, reuse not yet assessed. */
export type NoteLifecycle = "done" | "proven" | "review";

export interface FeedNote {
  id: string;
  project_key: string | null;
  slug: string;
  type: NoteType;
  title: string;
  summary: string;
  status: NoteStatus;
  /** Absent in caches from older builds. */
  reuse_status?: NoteReuseStatus | null;
  stale: boolean;
  token_estimate: number;
  tags: string[];
  updated_at: string;
  attachment_count: number;
  promotion: { status: PromotionStatus; card_status: string | null } | null;
  /** `source->>repo_key`: the repo a harvested note came from (a Shared note's home project). Absent in older caches. */
  origin_repo?: string | null;
}

export type NoteRow = Omit<Tables<"notes">, "fts" | "embedding">;
export type AttachmentRow = Pick<
  Tables<"attachments">,
  "id" | "filename" | "mime" | "bytes" | "summary" | "status" | "storage_path" | "error"
>;
export type PromotionRow = Pick<
  Tables<"promotions">,
  "id" | "environment_key" | "status" | "card_status" | "error" | "created_at"
>;
export interface LinkedNote {
  id: string;
  title: string;
  kind: string;
  direction: "out" | "in";
}

export interface NoteDetail {
  note: NoteRow;
  attachments: AttachmentRow[];
  links: LinkedNote[];
  promotions: PromotionRow[];
  /** Tandem environments, for "waiting for an offline connector" hints. Absent in caches from older builds. */
  environments?: EnvironmentRow[];
}

export type ProjectRow = Pick<Tables<"projects">, "key" | "title" | "aliases">;

export type CaptureRow = Pick<
  Tables<"captures">,
  "id" | "kind" | "source" | "raw_text" | "transcript" | "status" | "proposal" | "error" | "retry_count" | "created_at"
>;

const NOTE_COLUMNS =
  "id, owner_id, project_key, slug, type, title, summary, body_md, tags, status, reuse_status, origin, capture_id, source, stale, dedupe_key, content_hash, token_estimate, version, created_at, updated_at, deleted_at";
const FEED_COLUMNS =
  "id, project_key, slug, type, title, summary, status, reuse_status, stale, token_estimate, tags, updated_at, origin_repo:source->>repo_key, attachments(count), promotions(status, card_status, created_at)";

const ACTIVE_STATUSES: NoteStatus[] = ["inbox", "proposed", "draft", "active"];

export const isProven = (note: Pick<FeedNote, "tags" | "reuse_status">): boolean =>
  note.reuse_status === "proven" || note.tags.includes("proven");
export const needsReuseReview = (note: Pick<FeedNote, "status" | "reuse_status">): boolean =>
  note.status === "done" && note.reuse_status === "unassessed";

/** Done notes stay out of the live feed (like archived ones) and show only under a lifecycle lens. */
export function matchesLifecycle(note: Pick<FeedNote, "status" | "tags" | "reuse_status">, lifecycle: NoteLifecycle | null | undefined): boolean {
  if (lifecycle === "done") return note.status === "done";
  if (lifecycle === "review") return needsReuseReview(note);
  if (lifecycle === "proven") return isProven(note);
  return note.status !== "done";
}

/** Statuses the server should return for a filter. */
export function filterStatuses(filter: Pick<FeedFilter, "includeArchived" | "lifecycle">): NoteStatus[] {
  if (filter.lifecycle === "done" || filter.lifecycle === "review") return ["done"];
  const live: NoteStatus[] = filter.lifecycle === "proven" ? [...ACTIVE_STATUSES, "done"] : ACTIVE_STATUSES;
  return filter.includeArchived ? [...live, "archived"] : live;
}

function check<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  if (result.data === null) throw new Error("Empty server response");
  return result.data;
}

interface FeedRowRaw {
  id: string;
  project_key: string | null;
  slug: string;
  type: NoteType;
  title: string;
  summary: string;
  status: NoteStatus;
  reuse_status: NoteReuseStatus | null;
  stale: boolean;
  token_estimate: number;
  tags: string[];
  updated_at: string;
  origin_repo: string | null;
  attachments: { count: number }[];
  promotions: { status: PromotionStatus; card_status: string | null; created_at: string }[];
}

function latestPromotion<T extends { created_at: string }>(promotions: readonly T[]): T | undefined {
  return [...promotions].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
}

function toFeedNote(row: FeedRowRaw): FeedNote {
  const latest = latestPromotion(row.promotions);
  const { attachments, promotions: _promotions, ...rest } = row;
  return {
    ...rest,
    attachment_count: attachments[0]?.count ?? 0,
    promotion: latest ? { status: latest.status, card_status: latest.card_status } : null,
  };
}

/** Notes loaded for the list, the counts and the offline cache; matches the Mac index (`INDEX_CACHE_LIMIT`). */
export const FEED_LIMIT = 2000;
/** PostgREST `max-rows` (1000 on the stack): a bigger request is silently cut, so pages stay at or below it. */
const PAGE_SIZE = 1000;

/** Reads `range()` pages until a short page or `FEED_LIMIT`. `page` must apply a stable order. */
export async function fetchPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = PAGE_SIZE,
): Promise<T[]> {
  const rows: T[] = [];
  while (rows.length < FEED_LIMIT) {
    const size = Math.min(pageSize, FEED_LIMIT - rows.length);
    const batch = check(await page(rows.length, rows.length + size - 1));
    rows.push(...batch);
    if (batch.length < size) break;
  }
  return rows;
}

const SearchResponseSchema = z.object({ results: z.array(SearchNoteResultSchema) });

export async function fetchFeed(client: CortexClient, filter: FeedFilter): Promise<FeedNote[]> {
  const statuses = filterStatuses(filter);
  const query = filter.query.trim();
  const inLens = (note: FeedNote) => matchesLifecycle(note, filter.lifecycle);

  if (query) {
    const { data, error } = await client.functions.invoke<unknown>("search", {
      body: {
        mode: "search",
        query,
        project_key: filter.project,
        include_shared: filter.project === null || filter.project === SHARED_PROJECT_KEY,
        types: filter.type ? [filter.type] : undefined,
        statuses,
        limit: 50,
      },
    });
    if (error) throw new Error(error.message);
    const ids = SearchResponseSchema.parse(data).results.map((row) => row.id);
    if (ids.length === 0) return [];
    const rows = check(await client.from("notes").select(FEED_COLUMNS).in("id", ids).is("deleted_at", null));
    const byId = new Map(rows.map((row) => [row.id, toFeedNote(row)]));
    return ids.flatMap((id) => byId.get(id) ?? []).filter(inLens);
  }

  const list = async (projectKey: string | null, originRepo?: string) => {
    let request = client.from("notes").select(FEED_COLUMNS).in("status", statuses).is("deleted_at", null);
    if (projectKey !== null) request = request.eq("project_key", projectKey);
    if (originRepo !== undefined) request = request.eq("source->>repo_key", originRepo);
    if (filter.type !== null) request = request.eq("type", filter.type);
    const ordered = request.order("updated_at", { ascending: false }).order("id");
    return (await fetchPages((from, to) => ordered.range(from, to))).map(toFeedNote).filter(inLens);
  };
  // A real project also brings the Shared notes harvested from its repo; the screen shows them in their own section.
  const fromShared = filter.project !== null && filter.project !== SHARED_PROJECT_KEY;
  const [own, shared] = await Promise.all([list(filter.project), fromShared ? list(SHARED_PROJECT_KEY, filter.project ?? "") : []]);
  return [...own, ...shared];
}

/** Board statuses: a failed promotion never reached the Tandem board. */
const ON_BOARD: readonly PromotionStatus[] = ["pending", "claimed", "created"];

/** The Notes `On board` filter and the Projects `on board` count share this rule. */
export function isOnBoard(note: Pick<FeedNote, "promotion">): boolean {
  return note.promotion !== null && ON_BOARD.includes(note.promotion.status);
}

export interface ProjectStats {
  noteCount: number;
  boardCount: number;
  staleCount: number;
}

/** Per-project counts keyed by `project_key` (`null` = no project). Pass active notes only. */
export function aggregateProjectStats(
  notes: readonly Pick<FeedNote, "project_key" | "stale" | "promotion">[],
): Map<string | null, ProjectStats> {
  const stats = new Map<string | null, ProjectStats>();
  for (const note of notes) {
    const entry = stats.get(note.project_key) ?? { noteCount: 0, boardCount: 0, staleCount: 0 };
    entry.noteCount += 1;
    if (isOnBoard(note)) entry.boardCount += 1;
    if (note.stale) entry.staleCount += 1;
    stats.set(note.project_key, entry);
  }
  return stats;
}

/** Active-note counts for the Projects tab; one light query, no bodies. */
export async function fetchProjectStats(client: CortexClient): Promise<Map<string | null, ProjectStats>> {
  const query = client
    .from("notes")
    .select("id, project_key, stale, promotions(status, created_at)")
    .in("status", ACTIVE_STATUSES)
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .order("id");
  const rows = await fetchPages((from, to) => query.range(from, to));
  return aggregateProjectStats(
    rows.map((row) => {
      const latest = latestPromotion(row.promotions);
      return { project_key: row.project_key, stale: row.stale, promotion: latest ? { status: latest.status, card_status: null } : null };
    }),
  );
}

export async function fetchNoteDetail(client: CortexClient, id: string): Promise<NoteDetail> {
  const [note, attachments, links, promotions, environments] = await Promise.all([
    client.from("notes").select(NOTE_COLUMNS).eq("id", id).single(),
    client
      .from("attachments")
      .select("id, filename, mime, bytes, summary, status, storage_path, error")
      .eq("note_id", id)
      .order("created_at"),
    client.from("links").select("from_id, to_id, kind").or(`from_id.eq.${id},to_id.eq.${id}`),
    client
      .from("promotions")
      .select("id, environment_key, status, card_status, error, created_at")
      .eq("note_id", id)
      .order("created_at", { ascending: false }),
    client.from("tandem_environments").select("environment_key, label, last_seen"),
  ]);
  const linkRows = check(links);
  const otherIds = [...new Set(linkRows.map((link) => (link.from_id === id ? link.to_id : link.from_id)))];
  const titles = new Map<string, string>();
  if (otherIds.length > 0) {
    for (const row of check(await client.from("notes").select("id, title").in("id", otherIds).is("deleted_at", null))) {
      titles.set(row.id, row.title);
    }
  }
  return {
    note: check(note),
    attachments: check(attachments),
    promotions: check(promotions),
    environments: check(environments),
    links: linkRows.flatMap((link): LinkedNote[] => {
      const out = link.from_id === id;
      const other = out ? link.to_id : link.from_id;
      const title = titles.get(other);
      return title === undefined ? [] : [{ id: other, title, kind: link.kind, direction: out ? "out" : "in" }];
    }),
  };
}

/** Optimistic concurrency: `null` means someone else changed the note since `version`. */
export async function updateNote(
  client: CortexClient,
  id: string,
  version: number,
  patch: TablesUpdate<"notes">,
): Promise<NoteRow | null> {
  const { data, error } = await client
    .from("notes")
    .update(patch)
    .eq("id", id)
    .eq("version", version)
    .select(NOTE_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

// Trash: `deleted_at` set. Not a versioned field, so trashing never conflicts with an open edit.

export type TrashRow = Pick<Tables<"notes">, "id" | "title" | "project_key" | "type" | "status" | "deleted_at">;

export async function setNoteTrashed(client: CortexClient, id: string, trashed: boolean): Promise<void> {
  const { error } = await client.from("notes").update({ deleted_at: trashed ? new Date().toISOString() : null }).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Trashed notes, newest first; also tells the sync which cached notes to drop. */
export async function fetchTrash(client: CortexClient): Promise<TrashRow[]> {
  const query = client
    .from("notes")
    .select("id, title, project_key, type, status, deleted_at")
    .not("deleted_at", "is", null)
    .order("deleted_at", { ascending: false })
    .order("id");
  return fetchPages((from, to) => query.range(from, to));
}

/** Hard delete; the server only deletes the caller's notes that are already in Trash. */
export async function deleteNotesForever(client: CortexClient, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const { data, error } = await client.rpc("cortex_delete_notes_forever", { p_ids: [...ids] });
  if (error) throw new Error(error.message);
  return data ?? 0;
}

/** Newest open captures for the Inbox (pipeline, ready for review, failed). */
export async function fetchOpenCaptures(client: CortexClient): Promise<CaptureRow[]> {
  return check(
    await client
      .from("captures")
      .select("id, kind, source, raw_text, transcript, status, proposal, error, retry_count, created_at")
      .in("status", OPEN_CAPTURE_STATUSES)
      .order("created_at", { ascending: false })
      .limit(50),
  );
}

export async function listProjects(client: CortexClient): Promise<ProjectRow[]> {
  return check(await client.from("projects").select("key, title, aliases").order("key"));
}

/** Creates the project; when the key is already taken, returns that project with its own title. */
export async function addProject(client: CortexClient, key: string, title: string): Promise<ProjectRow> {
  const cleanKey = key.trim();
  if (!cleanKey) throw new Error("Enter a project key");
  const created = await client
    .from("projects")
    .insert({ key: cleanKey, title: title.trim() || cleanKey })
    .select("key, title, aliases")
    .single();
  if (created.error?.code !== UNIQUE_VIOLATION) return check(created);
  return check(await client.from("projects").select("key, title, aliases").eq("key", cleanKey).single());
}

/** Renames a project (`projects.title`); the key never changes. */
export async function renameProject(client: CortexClient, key: string, title: string): Promise<ProjectRow> {
  const clean = title.trim();
  if (!clean) throw new Error("Enter a project name");
  return check(await client.from("projects").update({ title: clean }).eq("key", key).select("key, title, aliases").single());
}

/** Blank active note for "New note"; the slug stays unique per project via a time-based suffix. */
export async function createNote(client: CortexClient, projectKey: string | null, now = Date.now()): Promise<NoteRow> {
  return check(
    await client
      .from("notes")
      .insert({
        project_key: projectKey,
        slug: `untitled-${now.toString(36)}`,
        type: "note",
        title: "Untitled",
        status: "active",
        origin: "manual",
      })
      .select(NOTE_COLUMNS)
      .single(),
  );
}

export async function loadPromotionTargets(client: CortexClient, projectKey: string | null): Promise<PromotionTargets> {
  if (!projectKey) return promotionTargets(null, [], []);
  const [environments, holders] = await Promise.all([
    client.from("tandem_environments").select("environment_key, label, last_seen"),
    client.from("project_environments").select("project_key, environment_key, last_seen").eq("project_key", projectKey),
  ]);
  return promotionTargets(projectKey, check(environments), check(holders));
}

export async function createPromotion(
  client: CortexClient,
  note: Pick<NoteRow, "id" | "project_key">,
  environmentKey: string,
): Promise<void> {
  const { error } = await client
    .from("promotions")
    .insert({ note_id: note.id, environment_key: environmentKey, project_key: note.project_key, status: "pending" });
  if (error) throw new Error(error.message);
}

export async function openAttachmentUrl(client: CortexClient, storagePath: string): Promise<string> {
  const { data, error } = await client.storage.from("files").createSignedUrl(storagePath, 300);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

export function supabaseAcceptApi(client: CortexClient): AcceptApi {
  return {
    async upsertNote(row) {
      const { data, error } = await client.from("notes").upsert(row, { onConflict: "owner_id,dedupe_key" }).select("id").single();
      return error ? { error } : { id: data.id };
    },
    async insertLink(row) {
      const { error } = await client.from("links").insert(row);
      return error;
    },
    async setCaptureStatus(captureId, status) {
      const { error } = await client.from("captures").update({ status }).eq("id", captureId);
      return error;
    },
  };
}
