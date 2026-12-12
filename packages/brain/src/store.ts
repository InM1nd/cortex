import {
  SearchNoteResultSchema,
  type NoteType,
  type SearchNoteResult,
  type Tables,
  type TablesInsert,
  type TablesUpdate,
} from "@cortex/core";
import { z } from "zod";
import type { Connection } from "./auth.ts";
import { errorMessage, fetchOnline, OfflineError } from "./config.ts";
import type { ProjectRef, ProjectStore } from "./repo.ts";

export type NoteDoc = Pick<
  Tables<"notes">,
  | "id"
  | "project_key"
  | "slug"
  | "type"
  | "title"
  | "summary"
  | "body_md"
  | "tags"
  | "status"
  | "reuse_status"
  | "stale"
  | "source"
  | "token_estimate"
  | "updated_at"
>;
export type AttachmentMeta = Pick<
  Tables<"attachments">,
  "id" | "note_id" | "filename" | "mime" | "bytes" | "sha256" | "summary" | "status" | "storage_path" | "created_at"
>;
export type ProjectRow = Pick<Tables<"projects">, "key" | "aliases" | "title">;
export type LinkRow = Pick<Tables<"links">, "from_id" | "to_id">;

export const NOTE_COLUMNS =
  "id, project_key, slug, type, title, summary, body_md, tags, status, reuse_status, stale, source, token_estimate, updated_at";
const ATTACHMENT_COLUMNS = "id, note_id, filename, mime, bytes, sha256, summary, status, storage_path, created_at";

export interface SearchParams {
  query: string;
  projectKey: string | null;
  types?: NoteType[];
  limit: number;
}

/** Thrown when an insert hits a unique constraint; the message names the constraint. */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** Everything the MCP tools, mirror and freshness check read or write. */
export interface BrainStore extends ProjectStore {
  readonly userId: string;
  search(params: SearchParams): Promise<SearchNoteResult[]>;
  getNotes(ids: readonly string[]): Promise<NoteDoc[]>;
  getAttachments(noteIds: readonly string[]): Promise<AttachmentMeta[]>;
  /** Includes a trashed note (`deleted_at` set): the dedupe key stays unique across Trash. */
  findNoteByDedupe(dedupeKey: string): Promise<(NoteDoc & { origin: string; deleted_at: string | null }) | null>;
  slugsInProject(projectKey: string | null, prefix: string): Promise<string[]>;
  insertNote(row: TablesInsert<"notes">): Promise<{ id: string; slug: string }>;
  updateNote(id: string, patch: TablesUpdate<"notes">): Promise<void>;
  /** Inserts a link; an existing (from_id, to_id, kind) is left as is. */
  upsertLink(row: TablesInsert<"links">): Promise<void>;
  insertCapture(rawText: string, clientId: string): Promise<string>;
  uploadFile(path: string, bytes: Uint8Array, mime: string): Promise<void>;
  insertAttachment(row: TablesInsert<"attachments">): Promise<void>;
  /** Notes whose `source.repo_key` is one of `repoKeys`. */
  listSourcedNotes(repoKeys: readonly string[]): Promise<NoteDoc[]>;
}

export interface MirrorData {
  projects: ProjectRow[];
  notes: NoteDoc[];
  links: LinkRow[];
  attachments: AttachmentMeta[];
}

export interface MirrorSource {
  fetchMirrorData(): Promise<MirrorData>;
  download(storagePath: string): Promise<Uint8Array>;
}

interface Result<T> {
  data: T | null;
  error: { message: string; code?: string } | null;
  status: number;
}

/** postgrest-js reports a failed fetch as status 0 rather than throwing. */
function must<R extends Result<unknown>>(result: R): NonNullable<R["data"]> {
  if (result.error) {
    if (result.status === 0 || result.status >= 502) throw new OfflineError(`server unreachable: ${result.error.message}`);
    if (result.error.code === "23505") throw new ConflictError(result.error.message);
    throw new Error(result.error.message);
  }
  if (result.data === null || result.data === undefined) throw new Error("empty response");
  return result.data as NonNullable<R["data"]>;
}

const PAGE = 1000;

async function fetchAllPages<T>(page: (from: number, to: number) => PromiseLike<Result<T[]>>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const batch: T[] = must(await page(from, from + PAGE - 1));
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
  }
}

const SearchResponseSchema = z.object({ results: z.array(SearchNoteResultSchema) });

/** BrainStore over Supabase; reads a fresh connection per call so long-lived processes survive token rotation. */
export class SupabaseStore implements BrainStore, MirrorSource {
  private readonly connection: Connection;
  private readonly fetchImpl: typeof fetch;

  constructor(connection: Connection, fetchImpl: typeof fetch = fetch) {
    this.connection = connection;
    this.fetchImpl = fetchImpl;
  }

  get userId(): string {
    return this.connection.session.userId;
  }

  private get db() {
    return this.connection.client;
  }

  async search(params: SearchParams): Promise<SearchNoteResult[]> {
    const { session } = this.connection;
    const response = await fetchOnline(this.fetchImpl, `${session.url}/functions/v1/search`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        apikey: session.anonKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        mode: "search",
        query: params.query,
        project_key: params.projectKey,
        include_shared: true,
        ...(params.types ? { types: params.types } : {}),
        limit: params.limit,
      }),
    });
    if (!response.ok) throw new Error(`search failed (${response.status}): ${(await response.text()).slice(0, 200)}`);
    return SearchResponseSchema.parse(await response.json()).results;
  }

  async getNotes(ids: readonly string[]): Promise<NoteDoc[]> {
    if (ids.length === 0) return [];
    return must(await this.db.from("notes").select(NOTE_COLUMNS).in("id", [...ids]).is("deleted_at", null));
  }

  async getAttachments(noteIds: readonly string[]): Promise<AttachmentMeta[]> {
    if (noteIds.length === 0) return [];
    return must(
      await this.db.from("attachments").select(ATTACHMENT_COLUMNS).in("note_id", [...noteIds]).order("created_at"),
    );
  }

  async findNoteByDedupe(dedupeKey: string) {
    const row = must(
      await this.db
        .from("notes")
        .select(`${NOTE_COLUMNS}, origin, deleted_at`)
        .eq("dedupe_key", dedupeKey)
        .limit(1),
    );
    return row[0] ?? null;
  }

  async slugsInProject(projectKey: string | null, prefix: string): Promise<string[]> {
    let query = this.db.from("notes").select("slug").like("slug", `${prefix}%`);
    query = projectKey === null ? query.is("project_key", null) : query.eq("project_key", projectKey);
    return must(await query).map((row) => row.slug);
  }

  async insertNote(row: TablesInsert<"notes">) {
    return must(await this.db.from("notes").insert(row).select("id, slug").single());
  }

  async updateNote(id: string, patch: TablesUpdate<"notes">): Promise<void> {
    const result = await this.db.from("notes").update(patch).eq("id", id);
    must({ ...result, data: result.error ? null : true });
  }

  async upsertLink(row: TablesInsert<"links">): Promise<void> {
    const result = await this.db
      .from("links")
      .upsert(row, { onConflict: "from_id,to_id,kind", ignoreDuplicates: true });
    must({ ...result, data: result.error ? null : true });
  }

  async insertCapture(rawText: string, clientId: string): Promise<string> {
    const row = must(
      await this.db
        .from("captures")
        .insert({ client_id: clientId, source: "mcp", kind: "text", raw_text: rawText })
        .select("id")
        .single(),
    );
    return row.id;
  }

  async uploadFile(path: string, bytes: Uint8Array, mime: string): Promise<void> {
    const { error } = await this.db.storage.from("files").upload(path, bytes, { contentType: mime, upsert: true });
    if (error) throw new Error(`upload failed: ${error.message}`);
  }

  async insertAttachment(row: TablesInsert<"attachments">): Promise<void> {
    const result = await this.db.from("attachments").insert(row);
    must({ ...result, data: result.error ? null : true });
  }

  async listSourcedNotes(repoKeys: readonly string[]): Promise<NoteDoc[]> {
    if (repoKeys.length === 0) return [];
    return fetchAllPages((from, to) =>
      this.db
        .from("notes")
        .select(NOTE_COLUMNS)
        .in("source->>repo_key", [...repoKeys])
        .is("deleted_at", null)
        .order("id")
        .range(from, to),
    );
  }

  async listProjects(): Promise<(ProjectRef & { tabula_entry_path: string | null })[]> {
    return must(await this.db.from("projects").select("key, aliases, tabula_entry_path"));
  }

  async setTabulaEntryPath(projectKey: string, path: string): Promise<void> {
    const result = await this.db.from("projects").update({ tabula_entry_path: path }).eq("key", projectKey);
    must({ ...result, data: result.error ? null : true });
  }

  async insertProject(project: { key: string; aliases: string[]; title: string }): Promise<void> {
    const result = await this.db
      .from("projects")
      .upsert({ owner_id: this.userId, ...project }, { onConflict: "owner_id,key", ignoreDuplicates: true });
    must({ ...result, data: result.error ? null : true });
  }

  async fetchMirrorData(): Promise<MirrorData> {
    const [projects, notes, links, attachments] = await Promise.all([
      fetchAllPages((from, to) => this.db.from("projects").select("key, aliases, title").order("key").range(from, to)),
      fetchAllPages((from, to) =>
        this.db
          .from("notes")
          .select(NOTE_COLUMNS)
          .in("status", ["active", "done", "archived"])
          .is("deleted_at", null)
          .order("id")
          .range(from, to),
      ),
      fetchAllPages((from, to) =>
        this.db.from("links").select("from_id, to_id").order("from_id").order("to_id").range(from, to),
      ),
      fetchAllPages((from, to) =>
        this.db
          .from("attachments")
          .select(ATTACHMENT_COLUMNS)
          .not("note_id", "is", null)
          .eq("status", "ready")
          .order("id")
          .range(from, to),
      ),
    ]);
    return { projects, notes, links, attachments };
  }

  async download(storagePath: string): Promise<Uint8Array> {
    const { data, error } = await this.db.storage.from("files").download(storagePath);
    if (error) throw new Error(`download ${storagePath} failed: ${errorMessage(error)}`);
    return new Uint8Array(await data.arrayBuffer());
  }
}
