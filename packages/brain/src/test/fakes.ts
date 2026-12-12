import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NoteType, SearchNoteResult, TablesInsert, TablesUpdate } from "@cortex/core";
import { OfflineError } from "../config.ts";
import type { ProjectRef } from "../repo.ts";
import { ConflictError, type AttachmentMeta, type BrainStore, type NoteDoc, type SearchParams } from "../store.ts";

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
  projects: (ProjectRef & { tabula_entry_path?: string | null })[] = [{ key: "_shared", aliases: [] }];
  notes: FakeNote[] = [];
  attachments: (AttachmentMeta & { capture_id?: string | null })[] = [];
  captures: { id: string; raw_text: string; client_id: string }[] = [];
  uploads = new Map<string, { bytes: Uint8Array; mime: string }>();
  searchCalls: SearchParams[] = [];
  insertedProjects: ProjectRef[] = [];
  updates: { id: string; patch: TablesUpdate<"notes"> }[] = [];
  links: TablesInsert<"links">[] = [];
  offline = false;

  private guard(): void {
    if (this.offline) throw new OfflineError("fetch failed");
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

  async upsertLink(row: TablesInsert<"links">): Promise<void> {
    this.guard();
    if (row.from_id === row.to_id) throw new Error("links_not_self");
    if (this.links.some((l) => l.from_id === row.from_id && l.to_id === row.to_id && l.kind === row.kind)) return;
    this.links.push(row);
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
