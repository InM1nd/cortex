import { z } from "zod";
import {
  SHARED_PROJECT_KEY,
  SearchNoteResultSchema,
  slugify,
  type CaptureStatus,
  type LinkKind,
  type NoteStatus,
  type NoteType,
  type Tables,
  type TablesInsert,
  type TablesUpdate,
} from "@cortex/core";
import { slugCandidate, MAX_SLUG_ATTEMPTS, type AcceptApi } from "./accept.ts";
import type { GraphLinkInput } from "./graph.ts";
import type { BatchStatusUpdate, HarvestDraft } from "./harvest.ts";
import type { NotePatch, NoteWriteApi } from "./noteSave.ts";
import { attachmentStoragePath, sha256Hex } from "./outbox.ts";
import { promotionTargets, type EnvironmentRow, type PromotionTargets } from "./promotion.ts";
import { defaultStore, readJson, type KeyValueStore } from "./storage.ts";
import type { CortexClient } from "./supabase.ts";

export type NoteRow = Omit<Tables<"notes">, "fts" | "embedding">;
export type ProjectRow = Pick<Tables<"projects">, "key" | "title" | "aliases" | "summary" | "stack">;
export type AttachmentRow = Pick<
  Tables<"attachments">,
  "id" | "filename" | "mime" | "bytes" | "summary" | "status" | "storage_path" | "error"
>;
export type PromotionRow = Pick<Tables<"promotions">, "id" | "environment_key" | "status" | "card_status" | "error" | "created_at">;
export type SettingsRow = Tables<"settings">;
export type CaptureRow = Pick<
  Tables<"captures">,
  "id" | "kind" | "source" | "raw_text" | "transcript" | "status" | "proposal" | "error" | "retry_count" | "created_at"
>;
export type LinkRow = GraphLinkInput;

/** Lightweight row for lists, wikilink completion, the graph and offline search. */
export type NoteIndexRow = Pick<
  Tables<"notes">,
  | "id"
  | "slug"
  | "title"
  | "summary"
  | "project_key"
  | "type"
  | "status"
  | "reuse_status"
  | "origin"
  | "tags"
  | "stale"
  | "token_estimate"
  | "updated_at"
> & {
  /** `source->>repo_key`: the repo a harvested note came from (a Shared note's home project). Absent in caches from older builds. */
  origin_repo?: string | null;
};

export interface NoteDetail {
  note: NoteRow;
  attachments: AttachmentRow[];
  links: { id: string; title: string; kind: LinkKind; direction: "out" | "in"; reason: string | null }[];
  outgoing: LinkRow[];
  promotions: PromotionRow[];
  /** Tandem environments, for "waiting for an offline connector" hints on pending promotions. */
  environments: EnvironmentRow[];
}

export interface NoteFilter {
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

const NOTE_COLUMNS =
  "id, owner_id, project_key, slug, type, title, summary, body_md, tags, status, reuse_status, origin, capture_id, source, stale, dedupe_key, content_hash, token_estimate, version, created_at, updated_at, deleted_at";
const INDEX_COLUMNS = "id, slug, title, summary, project_key, type, status, reuse_status, origin, tags, stale, token_estimate, updated_at, origin_repo:source->>repo_key";
const CAPTURE_COLUMNS = "id, kind, source, raw_text, transcript, status, proposal, error, retry_count, created_at";
export const OPEN_CAPTURE_STATUSES: CaptureStatus[] = ["queued", "transcribing", "triaging", "proposed", "failed"];
const LIVE_STATUSES: NoteStatus[] = ["inbox", "proposed", "draft", "active"];

function check<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  if (result.data === null) throw new Error("empty server response");
  return result.data;
}

// ---------------------------------------------------------------------------
// Note index + offline cache
// ---------------------------------------------------------------------------

const INDEX_CACHE_KEY = "cortex.noteIndex";
const INDEX_CACHE_LIMIT = 2000;

export function cachedIndex(store: KeyValueStore = defaultStore()): NoteIndexRow[] {
  return readJson<NoteIndexRow[]>(store, INDEX_CACHE_KEY) ?? [];
}

export async function fetchNoteIndex(client: CortexClient, store: KeyValueStore = defaultStore()): Promise<NoteIndexRow[]> {
  try {
    const rows = check(
      await client.from("notes").select(INDEX_COLUMNS).is("deleted_at", null).order("updated_at", { ascending: false }).limit(INDEX_CACHE_LIMIT),
    );
    try {
      store.setItem(INDEX_CACHE_KEY, JSON.stringify(rows));
    } catch {
      // Quota exceeded: the cache is only an offline convenience.
    }
    return rows;
  } catch (error) {
    const cached = cachedIndex(store);
    if (cached.length > 0) return cached;
    throw error;
  }
}

export const isProven = (note: Pick<NoteIndexRow, "tags" | "reuse_status">): boolean =>
  note.reuse_status === "proven" || note.tags.includes("proven");
export const needsReuseReview = (note: Pick<NoteIndexRow, "status" | "reuse_status">): boolean =>
  note.status === "done" && note.reuse_status === "unassessed";

/** Done notes stay out of the live feed (like archived ones) and show only under a lifecycle lens. */
export function matchesLifecycle(note: Pick<NoteIndexRow, "status" | "tags" | "reuse_status">, lifecycle: NoteLifecycle | null | undefined): boolean {
  if (lifecycle === "done") return note.status === "done";
  if (lifecycle === "review") return needsReuseReview(note);
  if (lifecycle === "proven") return isProven(note);
  return note.status !== "done";
}

/** Statuses the server search should return for a filter. */
export function filterStatuses(filter: Pick<NoteFilter, "includeArchived" | "lifecycle">): NoteStatus[] {
  if (filter.lifecycle === "done" || filter.lifecycle === "review") return ["done"];
  const live: NoteStatus[] = filter.lifecycle === "proven" ? [...LIVE_STATUSES, "done"] : LIVE_STATUSES;
  return filter.includeArchived ? [...live, "archived"] : live;
}

export function matchesNoteFilter(note: NoteIndexRow, filter: Omit<NoteFilter, "query">): boolean {
  if (!filter.includeArchived && note.status === "archived") return false;
  if (!matchesLifecycle(note, filter.lifecycle)) return false;
  if (filter.project !== null && note.project_key !== filter.project) return false;
  if (filter.type !== null && note.type !== filter.type) return false;
  return true;
}

/** Offline fallback for hybrid search: every query word must appear in title/summary/slug/tags. */
export function localSearch(notes: readonly NoteIndexRow[], filter: NoteFilter): NoteIndexRow[] {
  const words = filter.query.toLocaleLowerCase("ru").split(/\s+/).filter(Boolean);
  return notes.filter((note) => {
    if (!matchesNoteFilter(note, filter)) return false;
    const haystack = `${note.title} ${note.summary} ${note.slug} ${note.tags.join(" ")}`.toLocaleLowerCase("ru");
    return words.every((word) => haystack.includes(word));
  });
}

const SearchResponseSchema = z.object({ results: z.array(SearchNoteResultSchema) });

/** Hybrid search via `/functions/v1/search`; ids in rank order. Throws when offline. */
export async function searchNoteIds(client: CortexClient, filter: NoteFilter): Promise<string[]> {
  const { data, error } = await client.functions.invoke<unknown>("search", {
    body: {
      mode: "search",
      query: filter.query.trim(),
      project_key: filter.project,
      include_shared: filter.project === null || filter.project === SHARED_PROJECT_KEY,
      types: filter.type ? [filter.type] : undefined,
      statuses: filterStatuses(filter),
      limit: 50,
    },
  });
  if (error) throw new Error(error.message);
  return SearchResponseSchema.parse(data).results.map((row) => row.id);
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export async function fetchNote(client: CortexClient, id: string): Promise<NoteRow | null> {
  const { data, error } = await client.from("notes").select(NOTE_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function fetchNoteDetail(client: CortexClient, id: string): Promise<NoteDetail> {
  const [note, attachments, links, promotions, environments] = await Promise.all([
    client.from("notes").select(NOTE_COLUMNS).eq("id", id).single(),
    client.from("attachments").select("id, filename, mime, bytes, summary, status, storage_path, error").eq("note_id", id).order("created_at"),
    client.from("links").select("from_id, to_id, kind, reason").or(`from_id.eq.${id},to_id.eq.${id}`),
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
    for (const row of check(await client.from("notes").select("id, title").in("id", otherIds).is("deleted_at", null))) titles.set(row.id, row.title);
  }
  return {
    note: check(note),
    attachments: check(attachments),
    promotions: check(promotions),
    environments: check(environments),
    outgoing: linkRows.filter((link) => link.from_id === id),
    links: linkRows.flatMap((link) => {
      const out = link.from_id === id;
      const other = out ? link.to_id : link.from_id;
      const title = titles.get(other);
      return title === undefined ? [] : [{ id: other, title, kind: link.kind, direction: out ? ("out" as const) : ("in" as const), reason: link.reason }];
    }),
  };
}

export function noteWriteApi(client: CortexClient): NoteWriteApi<NoteRow> {
  return {
    async updateIfVersion(id, version, patch: NotePatch) {
      const { data, error } = await client
        .from("notes")
        .update(patch)
        .eq("id", id)
        .eq("version", version)
        .select(NOTE_COLUMNS)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data;
    },
    fetchNote: (id) => fetchNote(client, id),
  };
}

/** Same change for many notes (move to a project, archive). The server bumps each version. */
export async function bulkUpdateNotes(client: CortexClient, ids: readonly string[], patch: Pick<NotePatch, "project_key" | "status">): Promise<void> {
  if (ids.length === 0) return;
  const { error } = await client.from("notes").update(patch).in("id", [...ids]);
  if (error) throw new Error(error.code === "23505" ? "A note with the same name already exists in that project" : error.message);
}

/** Adds one tag to each note that doesn't have it yet. */
export async function addTagToNotes(client: CortexClient, notes: readonly Pick<NoteIndexRow, "id" | "tags">[], tag: string): Promise<void> {
  for (const note of notes) {
    if (note.tags.includes(tag)) continue;
    const { error } = await client.from("notes").update({ tags: [...note.tags, tag] }).eq("id", note.id);
    if (error) throw new Error(error.message);
  }
}

// ---------------------------------------------------------------------------
// Trash: `deleted_at` set. Not a versioned field, so trashing never conflicts with an open editor.
// ---------------------------------------------------------------------------

export type TrashRow = Pick<Tables<"notes">, "id" | "title" | "project_key" | "type" | "status" | "deleted_at">;

export async function setNoteTrashed(client: CortexClient, id: string, trashed: boolean): Promise<void> {
  const { error } = await client.from("notes").update({ deleted_at: trashed ? new Date().toISOString() : null }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function listTrash(client: CortexClient): Promise<TrashRow[]> {
  return check(
    await client
      .from("notes")
      .select("id, title, project_key, type, status, deleted_at")
      .not("deleted_at", "is", null)
      .order("deleted_at", { ascending: false })
      .limit(INDEX_CACHE_LIMIT),
  );
}

/** Hard delete; the server only deletes the caller's notes that are already in Trash. */
export async function deleteNotesForever(client: CortexClient, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const { data, error } = await client.rpc("cortex_delete_notes_forever", { p_ids: [...ids] });
  if (error) throw new Error(error.message);
  return data ?? 0;
}

const UNIQUE_VIOLATION = "23505";

export async function createNote(
  client: CortexClient,
  input: { title: string; type: NoteType; project_key: string | null; body_md?: string },
): Promise<NoteRow> {
  const base = slugify(input.title);
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
    const row: TablesInsert<"notes"> = {
      title: input.title.trim(),
      type: input.type,
      project_key: input.project_key,
      slug: slugCandidate(base, attempt),
      body_md: input.body_md ?? "",
      status: "active",
      origin: "manual",
    };
    const { data, error } = await client.from("notes").insert(row).select(NOTE_COLUMNS).single();
    if (!error) return data;
    if (error.code !== UNIQUE_VIOLATION) throw new Error(error.message);
  }
  throw new Error(`Couldn't find a unique slug for "${input.title}"`);
}

export async function listLinks(client: CortexClient): Promise<LinkRow[]> {
  return check(await client.from("links").select("from_id, to_id, kind, reason, created_by, confirmed").limit(10000));
}

export async function insertLinks(client: CortexClient, rows: TablesInsert<"links">[]): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await client.from("links").upsert(rows, { onConflict: "from_id,to_id,kind", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

export async function deleteLink(client: CortexClient, fromId: string, toId: string, kind: LinkKind): Promise<void> {
  const { error } = await client.from("links").delete().eq("from_id", fromId).eq("to_id", toId).eq("kind", kind);
  if (error) throw new Error(error.message);
}

// ---------------------------------------------------------------------------
// Harvest review
// ---------------------------------------------------------------------------

export async function fetchHarvestDrafts(client: CortexClient): Promise<HarvestDraft[]> {
  return check(
    await client
      .from("notes")
      .select("id, project_key, type, title, summary, body_md, source, token_estimate, version, updated_at")
      .eq("status", "draft")
      .eq("origin", "harvest")
      .is("deleted_at", null)
      .order("updated_at", { ascending: false })
      .limit(500),
  );
}

/** Returns how many notes changed; drafts reviewed elsewhere in the meantime are skipped. */
export async function applyBatchStatus(client: CortexClient, update: BatchStatusUpdate): Promise<number> {
  const rows = check(
    await client.from("notes").update(update.patch).in("id", update.ids).eq("status", update.from).select("id"),
  );
  return rows.length;
}

export async function countHarvestDrafts(client: CortexClient): Promise<number> {
  const { count, error } = await client
    .from("notes")
    .select("id", { count: "exact", head: true })
    .eq("status", "draft")
    .eq("origin", "harvest")
    .is("deleted_at", null);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

// ---------------------------------------------------------------------------
// Captures (Inbox)
// ---------------------------------------------------------------------------

export async function fetchOpenCaptures(client: CortexClient): Promise<CaptureRow[]> {
  return check(
    await client.from("captures").select(CAPTURE_COLUMNS).in("status", OPEN_CAPTURE_STATUSES).order("created_at", { ascending: false }).limit(100),
  );
}

export async function updateCapture(client: CortexClient, id: string, patch: TablesUpdate<"captures">): Promise<void> {
  const { error } = await client.from("captures").update(patch).eq("id", id);
  if (error) throw new Error(error.message);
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

// ---------------------------------------------------------------------------
// Projects, promotions, attachments, settings
// ---------------------------------------------------------------------------

const PROJECT_COLUMNS = "key, title, aliases, summary, stack";

export async function listProjects(client: CortexClient): Promise<ProjectRow[]> {
  return check(await client.from("projects").select(PROJECT_COLUMNS).order("key"));
}

/** Creates the project; when the key is already taken, returns that project with its own title. */
export async function addProject(client: CortexClient, key: string, title: string): Promise<ProjectRow> {
  const cleanKey = key.trim();
  if (!cleanKey) throw new Error("Enter a project key");
  const created = await client.from("projects").insert({ key: cleanKey, title: title.trim() || cleanKey }).select(PROJECT_COLUMNS).single();
  if (created.error?.code !== UNIQUE_VIOLATION) return check(created);
  return check(await client.from("projects").select(PROJECT_COLUMNS).eq("key", cleanKey).single());
}

export async function renameProject(client: CortexClient, key: string, title: string): Promise<ProjectRow> {
  const clean = title.trim();
  if (!clean) throw new Error("Enter a project name");
  return check(await client.from("projects").update({ title: clean }).eq("key", key).select(PROJECT_COLUMNS).single());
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

/** Upload to the `files` bucket and add an `attachments` row; process-file summarises it. */
export async function uploadNoteAttachment(
  client: CortexClient,
  userId: string,
  noteId: string,
  file: { name: string; mime: string; bytes: Uint8Array<ArrayBuffer> },
): Promise<void> {
  const id = crypto.randomUUID();
  const path = attachmentStoragePath(userId, id, file.name);
  const { error: uploadError } = await client.storage.from("files").upload(path, file.bytes, { contentType: file.mime, upsert: true });
  if (uploadError) throw new Error(uploadError.message);
  const { error } = await client.from("attachments").insert({
    id,
    note_id: noteId,
    storage_path: path,
    filename: file.name,
    mime: file.mime,
    bytes: file.bytes.byteLength,
    sha256: await sha256Hex(file.bytes),
  });
  if (error) throw new Error(error.message);
}

export async function attachmentUrl(client: CortexClient, storagePath: string): Promise<string> {
  const { data, error } = await client.storage.from("files").createSignedUrl(storagePath, 300, { download: true });
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

export async function fetchSettings(client: CortexClient): Promise<SettingsRow | null> {
  const { data, error } = await client.from("settings").select("*").maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function updateSettings(client: CortexClient, ownerId: string, patch: TablesUpdate<"settings">): Promise<void> {
  const { error } = await client.from("settings").update(patch).eq("owner_id", ownerId);
  if (error) throw new Error(error.message);
}
