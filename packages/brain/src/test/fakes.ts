import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NoteStatus, NoteType, SearchNoteResult, TablesInsert, TablesUpdate } from "@cortex/core";
import { OfflineError } from "../config.ts";
import type { ProjectRef } from "../repo.ts";
import {
  ConflictError,
  planLinkWrites,
  type AttachmentMeta,
  type BrainStore,
  type LinkDetailRow,
  type LinkFullRow,
  type LinkRef,
  type NoteDoc,
  type NoteGraphItem,
  type NoteSummaryFilter,
  type ProjectInput,
  type SecretLogRow,
  type SecretMeta,
  type SecretRow,
  type VaultRow,
  type SearchParams,
} from "../store.ts";

export const USER_ID = "00000000-0000-4000-8000-000000000001";

export type FakeNote = NoteDoc & { origin: string; dedupe_key: string | null; deleted_at: string | null };

let counter = 0;
export const fakeId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

export function makeNote(overrides: Partial<FakeNote> & Pick<FakeNote, "slug">): FakeNote {
  const body = overrides.body_md ?? `Body of ${overrides.slug}.`;
  return {
    id: fakeId(),
    project_key: null,
    type: "note",
    title: overrides.slug,
    summary: `Summary of ${overrides.slug}`,
    tags: [],
    status: "active",
    reuse_status: null,
    stale: false,
    source: {},
    token_estimate: Math.ceil(Buffer.byteLength(body) / 4),
    updated_at: "2026-12-01T10:00:00.000Z",
    origin: "manual",
    dedupe_key: null,
    deleted_at: null,
    ...overrides,
    body_md: body,
  };
}

/** In-memory BrainStore with the uniqueness rules of 0001_init.sql. */
export class FakeStore implements BrainStore {
  readonly userId = USER_ID;
  projects: (ProjectRef & { tabula_entry_path?: string | null; title?: string; summary?: string; stack?: string[] })[] = [{ key: "_shared", aliases: [] }];
  notes: FakeNote[] = [];
  attachments: (AttachmentMeta & { capture_id?: string | null })[] = [];
  captures: { id: string; raw_text: string; client_id: string }[] = [];
  uploads = new Map<string, { bytes: Uint8Array; mime: string }>();
  searchCalls: SearchParams[] = [];
  insertedProjects: ProjectRef[] = [];
  updates: { id: string; patch: TablesUpdate<"notes"> }[] = [];
  links: TablesInsert<"links">[] = [];
  /** Makes every link operation fail, for partial-failure tests. */
  linksBroken = false;
  offline = false;
  vault: VaultRow | null = null;
  secrets: SecretRow[] = [];
  secretLog: SecretLogRow[] = [];

  private guard(): void {
    if (this.offline) throw new OfflineError("fetch failed");
  }

  async getVault() {
    this.guard();
    return this.vault;
  }

  async createVault(row: VaultRow) {
    this.guard();
    if (this.vault) throw new ConflictError("duplicate key value violates unique constraint \"secret_vaults_pkey\"");
    this.vault = row;
  }

  async listSecrets(projectKey?: string): Promise<SecretMeta[]> {
    this.guard();
    return this.secrets
      .filter((s) => projectKey === undefined || s.project_key === projectKey)
      .map(({ ciphertext: _c, nonce: _n, crypto_version: _v, ...meta }) => meta);
  }

  async getSecret(name: string) {
    this.guard();
    return structuredClone(this.secrets.find((s) => s.name === name)) ?? null;
  }

  async insertSecret(row: TablesInsert<"secrets">) {
    this.guard();
    if (this.secrets.some((s) => s.name === row.name)) throw new ConflictError("duplicate key value violates unique constraint \"secrets_owner_name_key\"");
    this.secrets.push({ project_key: null, description: "", filename: null, env_names: [], agent_access: false, updated_at: "2026-12-01T10:00:00Z", ...row });
  }

  async updateSecret(id: string, patch: TablesUpdate<"secrets">, whileAccessible = false) {
    this.guard();
    const secret = this.secrets.find((s) => s.id === id && (!whileAccessible || s.agent_access));
    if (secret) Object.assign(secret, patch);
    return secret !== undefined;
  }

  async deleteSecret(id: string) {
    this.guard();
    this.secrets = this.secrets.filter((s) => s.id !== id);
  }

  async logSecret({ secret_name, action, client }: TablesInsert<"secret_access_log">) {
    this.guard();
    this.secretLog.push({ secret_name, action, client, created_at: "2026-12-01T10:00:00Z" });
  }

  async listSecretLog(limit: number, name?: string) {
    this.guard();
    return this.secretLog.filter((l) => name === undefined || l.secret_name === name).reverse().slice(0, limit);
  }

  async search(params: SearchParams): Promise<SearchNoteResult[]> {
    this.guard();
    this.searchCalls.push(params);
    const q = params.query.toLowerCase();
    return this.notes
      .filter((n) => n.status === "active" && n.deleted_at === null)
      .filter((n) => params.projectKey === null || n.project_key === params.projectKey || n.project_key === "_shared")
      .filter((n) => !params.types || params.types.includes(n.type as NoteType))
      .filter((n) => !q || `${n.title} ${n.summary} ${n.body_md}`.toLowerCase().includes(q))
      .slice(0, params.limit)
      .map((n) => ({
        id: n.id,
        project_key: n.project_key,
        slug: n.slug,
        type: n.type,
        title: n.title,
        summary: n.summary,
        status: n.status,
        stale: n.stale,
        token_estimate: n.token_estimate,
        tags: n.tags,
        score: 1,
        updated_at: n.updated_at,
      }));
  }

  async getNotes(ids: readonly string[]): Promise<NoteDoc[]> {
    this.guard();
    return this.notes.filter((n) => ids.includes(n.id) && n.deleted_at === null);
  }

  async getAttachments(noteIds: readonly string[]): Promise<AttachmentMeta[]> {
    this.guard();
    return this.attachments.filter((a) => a.note_id !== null && noteIds.includes(a.note_id));
  }

  async findNoteByDedupe(dedupeKey: string) {
    this.guard();
    return this.notes.find((n) => n.dedupe_key === dedupeKey) ?? null;
  }

  async slugsInProject(projectKey: string | null, prefix: string): Promise<string[]> {
    return this.notes.filter((n) => n.project_key === projectKey && n.slug.startsWith(prefix)).map((n) => n.slug);
  }

  async insertNote(row: TablesInsert<"notes">): Promise<{ id: string; slug: string }> {
    this.guard();
    if (row.dedupe_key && this.notes.some((n) => n.dedupe_key === row.dedupe_key)) {
      throw new ConflictError("duplicate key value violates unique constraint \"notes_owner_dedupe_key\"");
    }
    const projectKey = row.project_key ?? null;
    if (this.notes.some((n) => n.project_key === projectKey && n.slug === row.slug)) {
      throw new ConflictError("duplicate key value violates unique constraint \"notes_owner_project_slug_key\"");
    }
    if (projectKey !== null && !this.projects.some((p) => p.key === projectKey)) throw new Error("notes_project_fk");
    const note = makeNote({
      slug: row.slug,
      project_key: projectKey,
      type: row.type,
      title: row.title,
      summary: row.summary ?? "",
      body_md: row.body_md ?? "",
      tags: row.tags ?? [],
      status: row.status ?? "inbox",
      source: row.source ?? {},
      origin: row.origin ?? "manual",
      dedupe_key: row.dedupe_key ?? null,
    });
    this.notes.push(note);
    return { id: note.id, slug: note.slug };
  }

  async updateNote(id: string, patch: TablesUpdate<"notes">): Promise<void> {
    this.guard();
    this.updates.push({ id, patch });
    const note = this.notes.find((n) => n.id === id);
    if (note) Object.assign(note, patch);
  }

  async createProject({ aliases = [], ...input }: ProjectInput) {
    this.guard();
    const existing =
      this.projects.find((p) => p.key === input.key) ?? this.projects.find((p) => p.aliases.includes(input.key));
    const { key, ...fields } = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as typeof input;
    if (existing) {
      Object.assign(existing, fields, { aliases: [...new Set([...existing.aliases, ...aliases])] });
      return { key: existing.key, created: false };
    }
    this.projects.push({ key, aliases, ...(fields as { title: string }) });
    return { key, created: true };
  }

  async updateNotesStatus(ids: readonly string[], status: NoteStatus): Promise<string[]> {
    this.guard();
    const notes = this.notes.filter((n) => ids.includes(n.id) && n.deleted_at === null);
    for (const note of notes) note.status = status;
    return notes.map((n) => n.id);
  }

  async upsertLinks(rows: readonly TablesInsert<"links">[], options: { overwriteReason?: boolean } = {}): Promise<number> {
    this.guard();
    if (this.linksBroken) throw new Error("links unavailable");
    if (rows.some((r) => r.from_id === r.to_id)) throw new Error("links_not_self");
    const existing = this.links.map((l) => ({ ...l, reason: l.reason ?? null, confirmed: l.confirmed ?? false }));
    const { inserts, updates } = planLinkWrites(rows, existing, options.overwriteReason);
    this.links.push(...inserts);
    for (const { link, patch } of updates) {
      const stored = this.links.find((l) => l.from_id === link.from_id && l.to_id === link.to_id && l.kind === link.kind);
      if (stored) Object.assign(stored, patch);
    }
    return inserts.length + updates.length;
  }

  async deleteLinks(items: readonly LinkRef[]): Promise<number> {
    this.guard();
    const before = this.links.length;
    this.links = this.links.filter(
      (l) => !items.some((i) => i.from_id === l.from_id && i.to_id === l.to_id && (!i.kind || i.kind === l.kind)),
    );
    return before - this.links.length;
  }

  private joinedLinks() {
    const live = (id: string) => this.notes.find((n) => n.id === id && n.deleted_at === null);
    return this.links.flatMap((l) => {
      const from = live(l.from_id);
      const to = live(l.to_id);
      const link = {
        from_id: l.from_id,
        to_id: l.to_id,
        kind: l.kind,
        reason: l.reason ?? null,
        confirmed: l.confirmed ?? false,
        created_by: l.created_by ?? ("user" as const),
      };
      return from && to ? [{ link, from, to }] : [];
    });
  }

  async listLinksForNotes(noteIds: readonly string[]): Promise<LinkDetailRow[]> {
    this.guard();
    const end = ({ slug, title, project_key }: FakeNote) => ({ slug, title, project_key });
    return this.joinedLinks().flatMap(({ link, from, to }) => [
      ...(noteIds.includes(from.id) ? [{ ...link, ...end(to), note_id: from.id, direction: "out" as const }] : []),
      ...(noteIds.includes(to.id) ? [{ ...link, ...end(from), note_id: to.id, direction: "in" as const }] : []),
    ]);
  }

  async listAllLinks({ projectKey }: { projectKey?: string } = {}): Promise<LinkFullRow[]> {
    this.guard();
    return this.joinedLinks()
      .filter(({ from, to }) => projectKey === undefined || [from.project_key, to.project_key].includes(projectKey))
      .map(({ link, from, to }) => ({
        ...link,
        from_slug: from.slug,
        from_project_key: from.project_key,
        to_slug: to.slug,
        to_project_key: to.project_key,
      }));
  }

  async listNoteSummaries(filter: NoteSummaryFilter = {}): Promise<NoteGraphItem[]> {
    this.guard();
    return this.notes
      .filter((n) => n.deleted_at === null)
      .filter((n) => filter.projectKey === undefined || n.project_key === filter.projectKey)
      .filter((n) => filter.includeDrafts || n.status === "active" || n.status === "done")
      .filter((n) => !filter.ids || filter.ids.includes(n.id))
      .filter((n) => !filter.slugs || filter.slugs.includes(n.slug))
      .map(({ id, project_key, slug, type, title, status }) => ({ id, project_key, slug, type, title, status }));
  }

  async insertCapture(rawText: string, clientId: string): Promise<string> {
    this.guard();
    const id = fakeId();
    this.captures.push({ id, raw_text: rawText, client_id: clientId });
    return id;
  }

  async uploadFile(path: string, bytes: Uint8Array, mime: string): Promise<void> {
    this.uploads.set(path, { bytes, mime });
  }

  async insertAttachment(row: TablesInsert<"attachments">): Promise<void> {
    this.attachments.push({
      id: row.id ?? fakeId(),
      note_id: row.note_id ?? null,
      capture_id: row.capture_id ?? null,
      filename: row.filename,
      mime: row.mime,
      bytes: row.bytes,
      sha256: row.sha256 ?? null,
      summary: row.summary ?? null,
      status: row.status ?? "queued",
      storage_path: row.storage_path,
      created_at: "2026-12-01T10:00:00.000Z",
    });
  }

  async listSourcedNotes(repoKeys: readonly string[]): Promise<NoteDoc[]> {
    return this.notes.filter(
      (n) => n.deleted_at === null && n.source.repo_key !== undefined && repoKeys.includes(n.source.repo_key),
    );
  }

  async listProjects(): Promise<ProjectRef[]> {
    this.guard();
    return this.projects;
  }

  async setTabulaEntryPath(projectKey: string, path: string): Promise<void> {
    const project = this.projects.find((p) => p.key === projectKey);
    if (project) project.tabula_entry_path = path;
  }

  async insertProject(project: { key: string; aliases: string[]; title: string }): Promise<void> {
    this.insertedProjects.push(project);
    if (!this.projects.some((p) => p.key === project.key)) this.projects.push(project);
  }
}

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `brain-${prefix}-`));
}

export function gitCmd(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();
}

/** A repo whose key is `github.com/me/app`. */
export function makeRepo(): string {
  const dir = tempDir("repo");
  gitCmd(dir, "init", "-q");
  gitCmd(dir, "remote", "add", "origin", "git@github.com:me/app.git");
  return dir;
}
