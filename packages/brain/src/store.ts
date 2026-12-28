import {
  SearchNoteResultSchema,
  type LinkKind,
  type NoteStatus,
  type NoteType,
  type SearchNoteResult,
  type Tables,
  type TablesInsert,
  type TablesUpdate,
} from "@cortex/core";
import { z } from "zod";
import type { Connection } from "./auth.ts";
import { errorMessage, fetchOnline, OfflineError, redactSecrets } from "./config.ts";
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
export type LinkRow = Pick<Tables<"links">, "from_id" | "to_id" | "kind" | "reason">;

type LinkFields = LinkRow & Pick<Tables<"links">, "confirmed" | "created_by">;
type LinkEnd = Pick<Tables<"notes">, "slug" | "title" | "project_key">;

/** A link as seen from `note_id`; slug, title and project_key describe the note at the other end. */
export type LinkDetailRow = LinkFields & LinkEnd & { note_id: string; direction: "out" | "in" };
export type LinkFullRow = LinkFields & {
  from_slug: string;
  from_project_key: string | null;
  to_slug: string;
  to_project_key: string | null;
};
export type LinkRef = { from_id: string; to_id: string; kind?: LinkKind | undefined };
export type NoteGraphItem = Pick<Tables<"notes">, "id" | "project_key" | "slug" | "type" | "title" | "status">;

/** What `brain secret list` and agents may see; never the ciphertext. */
export type SecretMeta = Pick<
  Tables<"secrets">,
  "id" | "name" | "project_key" | "kind" | "description" | "filename" | "env_names" | "agent_access" | "updated_at"
>;
export type SecretRow = SecretMeta & Pick<Tables<"secrets">, "ciphertext" | "nonce" | "crypto_version">;
export type VaultRow = Pick<Tables<"secret_vaults">, "key_check" | "nonce" | "crypto_version">;
export type SecretLogRow = Pick<Tables<"secret_access_log">, "secret_name" | "action" | "client" | "created_at">;

/** The tables of 0011_secrets.sql: ciphertext and metadata only, see secrets.ts. */
export interface SecretRows {
  readonly userId: string;
  getVault(): Promise<VaultRow | null>;
  /** Throws `ConflictError` when the user already has a vault. */
  createVault(row: VaultRow): Promise<void>;
  listSecrets(projectKey?: string): Promise<SecretMeta[]>;
  getSecret(name: string): Promise<SecretRow | null>;
  insertSecret(row: TablesInsert<"secrets">): Promise<void>;
  /** With `whileAccessible`, only if agent access is still on. False when no row was changed. */
  updateSecret(id: string, patch: TablesUpdate<"secrets">, whileAccessible?: boolean): Promise<boolean>;
  deleteSecret(id: string): Promise<void>;
  logSecret(row: TablesInsert<"secret_access_log">): Promise<void>;
  /** Newest first. */
  listSecretLog(limit: number, name?: string): Promise<SecretLogRow[]>;
}

export interface NoteSummaryFilter {
  projectKey?: string;
  /** Every status instead of just active and done. Trashed notes are never returned. */
  includeDrafts?: boolean;
  ids?: readonly string[];
  slugs?: readonly string[];
}

/** Omitted optional fields keep their stored value; aliases are added to the stored ones. */
export interface ProjectInput {
  key: string;
  title: string;
  summary?: string | undefined;
  stack?: string[] | undefined;
  aliases?: string[] | undefined;
}

export const NOTE_COLUMNS =
  "id, project_key, slug, type, title, summary, body_md, tags, status, reuse_status, stale, source, token_estimate, updated_at";
const JOINED_LINK_COLUMNS =
  "from_id, to_id, kind, reason, confirmed, created_by, from:notes!links_from_fk(slug, title, project_key, deleted_at), to:notes!links_to_fk(slug, title, project_key, deleted_at)";
const SECRET_COLUMNS = "id, name, project_key, kind, description, filename, env_names, agent_access, updated_at";
const ATTACHMENT_COLUMNS = "id, note_id, filename, mime, bytes, sha256, summary, status, storage_path, created_at";

export interface SearchParams {
  query: string;
  projectKey: string | null;
  types?: NoteType[];
  limit: number;
}

type LinkPatch = { reason?: string; confirmed?: boolean };
export interface LinkWrites {
  inserts: TablesInsert<"links">[];
  updates: { link: LinkRow; patch: LinkPatch }[];
}

const linkKey = (l: { from_id: string; to_id: string; kind: string }) => `${l.from_id} ${l.to_id} ${l.kind}`;

/**
 * What `upsertLinks` writes. A stored reason is only filled in when empty, or replaced on
 * `overwriteReason`; an empty new reason never erases it. Confirming is one-way unless overwriting.
 */
export function planLinkWrites(
  rows: readonly TablesInsert<"links">[],
  existing: readonly (LinkRow & { confirmed: boolean })[],
  overwriteReason = false,
): LinkWrites {
  const stored = new Map(existing.map((l) => [linkKey(l), l]));
  const plan: LinkWrites = { inserts: [], updates: [] };
  for (const row of new Map(rows.map((r) => [linkKey(r), r])).values()) {
    const old = stored.get(linkKey(row));
    if (!old) {
      // PostgREST bulk inserts write NULL for keys missing from some rows: give every row all of them.
      plan.inserts.push({
        from_id: row.from_id,
        to_id: row.to_id,
        kind: row.kind,
        created_by: row.created_by ?? "agent",
        confirmed: row.confirmed ?? true,
        reason: row.reason || null,
      });
      continue;
    }
    const patch: LinkPatch = {};
    if (row.reason && row.reason !== old.reason && (overwriteReason || !old.reason)) patch.reason = row.reason;
    if (row.confirmed !== undefined && row.confirmed !== old.confirmed && (row.confirmed || overwriteReason)) {
      patch.confirmed = row.confirmed;
    }
    if (Object.keys(patch).length > 0) plan.updates.push({ link: old, patch });
  }
  return plan;
}

/** Thrown when an insert hits a unique constraint; the message names the constraint. */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** Everything the MCP tools, mirror and freshness check read or write. */
export interface BrainStore extends ProjectStore, SecretRows {
  readonly userId: string;
  search(params: SearchParams): Promise<SearchNoteResult[]>;
  getNotes(ids: readonly string[]): Promise<NoteDoc[]>;
  getAttachments(noteIds: readonly string[]): Promise<AttachmentMeta[]>;
  /** Includes a trashed note (`deleted_at` set): the dedupe key stays unique across Trash. */
  findNoteByDedupe(dedupeKey: string): Promise<(NoteDoc & { origin: string; deleted_at: string | null }) | null>;
  slugsInProject(projectKey: string | null, prefix: string): Promise<string[]>;
  insertNote(row: TablesInsert<"notes">): Promise<{ id: string; slug: string }>;
  updateNote(id: string, patch: TablesUpdate<"notes">): Promise<void>;
  listProjects(): Promise<(ProjectRef & { title?: string })[]>;
  /** Creates the project, or updates the one that has `key` as its key or alias. Returns the stored key. */
  createProject(input: ProjectInput): Promise<{ key: string; created: boolean }>;
  /** Returns the ids that exist outside Trash and now have `status`. */
  updateNotesStatus(ids: readonly string[], status: NoteStatus): Promise<string[]>;
  /** Merges per `planLinkWrites`; returns how many links were inserted or changed. */
  upsertLinks(rows: readonly TablesInsert<"links">[], options?: { overwriteReason?: boolean }): Promise<number>;
  /** Without `kind`, removes every kind from `from_id` to `to_id`. Returns how many were removed. */
  deleteLinks(items: readonly LinkRef[]): Promise<number>;
  /** Links to or from the notes; one row per note and link, without trashed neighbours. */
  listLinksForNotes(noteIds: readonly string[]): Promise<LinkDetailRow[]>;
  /** Links between live notes, optionally those touching one project. */
  listAllLinks(filter?: { projectKey?: string }): Promise<LinkFullRow[]>;
  listNoteSummaries(filter?: NoteSummaryFilter): Promise<NoteGraphItem[]>;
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
    if (!response.ok) throw new Error(`search failed (${response.status}): ${redactSecrets(await response.text()).slice(0, 200)}`);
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

  async createProject(input: ProjectInput) {
    const projects = must(await this.db.from("projects").select("key, aliases"));
    const existing =
      projects.find((p) => p.key === input.key) ?? projects.find((p) => p.aliases.includes(input.key));
    const fields = {
      title: input.title,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.stack !== undefined ? { stack: input.stack } : {}),
    };
    if (existing) {
      const aliases = [...new Set([...existing.aliases, ...(input.aliases ?? [])])];
      const result = await this.db.from("projects").update({ ...fields, aliases }).eq("key", existing.key);
      must({ ...result, data: result.error ? null : true });
      return { key: existing.key, created: false };
    }
    const result = await this.db
      .from("projects")
      .insert({ owner_id: this.userId, key: input.key, ...fields, aliases: input.aliases ?? [] });
    must({ ...result, data: result.error ? null : true });
    return { key: input.key, created: true };
  }

  async updateNotesStatus(ids: readonly string[], status: NoteStatus): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = must(
      await this.db.from("notes").update({ status }).in("id", [...ids]).is("deleted_at", null).select("id"),
    );
    return rows.map((row) => row.id);
  }

  async upsertLinks(rows: readonly TablesInsert<"links">[], options: { overwriteReason?: boolean } = {}): Promise<number> {
    if (rows.length === 0) return 0;
    const fromIds = [...new Set(rows.map((r) => r.from_id))];
    const existing = await fetchAllPages((from, to) =>
      this.db
        .from("links")
        .select("from_id, to_id, kind, reason, confirmed")
        .in("from_id", fromIds)
        .order("from_id")
        .order("to_id")
        .order("kind")
        .range(from, to),
    );
    const { inserts, updates } = planLinkWrites(rows, existing, options.overwriteReason);
    if (inserts.length > 0) {
      // A concurrent writer may have added the same link: keep theirs.
      const result = await this.db.from("links").upsert(inserts, { onConflict: "from_id,to_id,kind", ignoreDuplicates: true });
      must({ ...result, data: result.error ? null : true });
    }
    for (const { link, patch } of updates) {
      const result = await this.db.from("links").update(patch).match({ from_id: link.from_id, to_id: link.to_id, kind: link.kind });
      must({ ...result, data: result.error ? null : true });
    }
    return inserts.length + updates.length;
  }

  async deleteLinks(items: readonly LinkRef[]): Promise<number> {
    let removed = 0;
    for (const { from_id, to_id, kind } of items) {
      const query = this.db.from("links").delete().eq("from_id", from_id).eq("to_id", to_id);
      removed += must(await (kind ? query.eq("kind", kind) : query).select("kind")).length;
    }
    return removed;
  }

  /** Links joined with both notes; `noteIds` must be UUIDs, they go into the filter verbatim. */
  private async joinedLinks(noteIds?: readonly string[]) {
    const rows = await fetchAllPages((from, to) => {
      const query = this.db.from("links").select(JOINED_LINK_COLUMNS);
      const list = noteIds?.join(",");
      return (list === undefined ? query : query.or(`from_id.in.(${list}),to_id.in.(${list})`))
        .order("from_id")
        .order("to_id")
        .order("kind")
        .range(from, to);
    });
    return rows.flatMap(({ from, to, ...link }) =>
      from.deleted_at === null && to.deleted_at === null ? [{ link, from, to }] : [],
    );
  }

  async listLinksForNotes(noteIds: readonly string[]): Promise<LinkDetailRow[]> {
    if (noteIds.length === 0) return [];
    const wanted = new Set(noteIds);
    const end = ({ slug, title, project_key }: LinkEnd): LinkEnd => ({ slug, title, project_key });
    return (await this.joinedLinks(noteIds)).flatMap(({ link, from, to }) => [
      ...(wanted.has(link.from_id) ? [{ ...link, ...end(to), note_id: link.from_id, direction: "out" as const }] : []),
      ...(wanted.has(link.to_id) ? [{ ...link, ...end(from), note_id: link.to_id, direction: "in" as const }] : []),
    ]);
  }

  // ponytail: reads every link and filters here; push the project filter into SQL past ~10k links.
  async listAllLinks(filter: { projectKey?: string } = {}): Promise<LinkFullRow[]> {
    const { projectKey } = filter;
    return (await this.joinedLinks())
      .filter(({ from, to }) => projectKey === undefined || from.project_key === projectKey || to.project_key === projectKey)
      .map(({ link, from, to }) => ({
        ...link,
        from_slug: from.slug,
        from_project_key: from.project_key,
        to_slug: to.slug,
        to_project_key: to.project_key,
      }));
  }

  async listNoteSummaries(filter: NoteSummaryFilter = {}): Promise<NoteGraphItem[]> {
    if (filter.ids?.length === 0 || filter.slugs?.length === 0) return [];
    return fetchAllPages((from, to) => {
      let query = this.db.from("notes").select("id, project_key, slug, type, title, status").is("deleted_at", null);
      if (filter.projectKey !== undefined) query = query.eq("project_key", filter.projectKey);
      if (!filter.includeDrafts) query = query.in("status", ["active", "done"]);
      if (filter.ids) query = query.in("id", [...filter.ids]);
      // postgrest-js does not escape these inside a quoted list item; no slug contains them.
      if (filter.slugs) query = query.in("slug", filter.slugs.filter((slug) => !/["\\]/.test(slug)));
      return query.order("id").range(from, to);
    });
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

  async listProjects(): Promise<(ProjectRef & { title: string; tabula_entry_path: string | null })[]> {
    return must(await this.db.from("projects").select("key, aliases, title, tabula_entry_path"));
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

  async getVault(): Promise<VaultRow | null> {
    return must(await this.db.from("secret_vaults").select("key_check, nonce, crypto_version").limit(1))[0] ?? null;
  }

  async createVault(row: VaultRow): Promise<void> {
    const result = await this.db.from("secret_vaults").insert(row);
    must({ ...result, data: result.error ? null : true });
  }

  async listSecrets(projectKey?: string): Promise<SecretMeta[]> {
    return fetchAllPages((from, to) => {
      const query = this.db.from("secrets").select(SECRET_COLUMNS);
      return (projectKey === undefined ? query : query.eq("project_key", projectKey)).order("name").range(from, to);
    });
  }

  async getSecret(name: string): Promise<SecretRow | null> {
    const rows = must(
      await this.db.from("secrets").select(`${SECRET_COLUMNS}, ciphertext, nonce, crypto_version`).eq("name", name).limit(1),
    );
    return rows[0] ?? null;
  }

  async insertSecret(row: TablesInsert<"secrets">): Promise<void> {
    const result = await this.db.from("secrets").insert(row);
    must({ ...result, data: result.error ? null : true });
  }

  async updateSecret(id: string, patch: TablesUpdate<"secrets">, whileAccessible = false): Promise<boolean> {
    const query = this.db.from("secrets").update(patch).eq("id", id);
    return must(await (whileAccessible ? query.eq("agent_access", true) : query).select("id")).length > 0;
  }

  async deleteSecret(id: string): Promise<void> {
    const result = await this.db.from("secrets").delete().eq("id", id);
    must({ ...result, data: result.error ? null : true });
  }

  async logSecret(row: TablesInsert<"secret_access_log">): Promise<void> {
    const result = await this.db.from("secret_access_log").insert(row);
    must({ ...result, data: result.error ? null : true });
  }

  async listSecretLog(limit: number, name?: string): Promise<SecretLogRow[]> {
    const query = this.db.from("secret_access_log").select("secret_name, action, client, created_at");
    return must(
      await (name === undefined ? query : query.eq("secret_name", name))
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit),
    );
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
        this.db
          .from("links")
          .select("from_id, to_id, kind, reason")
          .order("from_id")
          .order("to_id")
          .order("kind")
          .range(from, to),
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
