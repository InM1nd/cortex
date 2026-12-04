import type {
  AttachmentRow,
  CaptureRow,
  NoteContent,
  ProjectBrief,
  SearchNoteResult,
  Settings,
} from "./schemas.ts";
import { DEFAULT_SETTINGS } from "./schemas.ts";
import type { AttachmentPatch, CapturePatch, CortexStore, SearchParams } from "./store.ts";

export const OWNER = "a0000000-0000-4000-8000-00000000000a";
export const CAPTURE_ID = "c0000000-0000-4000-8000-000000000001";
export const NOTE_ID = "6f1c2c9a-6b7e-4c1e-9d2a-0a1b2c3d4e5f";
export const ATTACHMENT_ID = "f0000000-0000-4000-8000-000000000001";

export function validItem(overrides: Record<string, unknown> = {}) {
  return {
    type: "idea",
    project_key: null,
    title: "Retry captures with pg_cron",
    summary: "Re-invoke process-capture for failed rows every five minutes",
    body_md: "Use cron.schedule.",
    tags: ["supabase"],
    links: [],
    confidence: 0.9,
    ...overrides,
  };
}

export function captureRow(overrides: Partial<CaptureRow> = {}): CaptureRow {
  return {
    id: CAPTURE_ID,
    owner_id: OWNER,
    kind: "text",
    source: "android",
    raw_text: "idea: retry failed captures with pg_cron",
    audio_path: null,
    transcript: null,
    status: "queued",
    retry_count: 0,
    created_at: "2026-12-04T10:00:00Z",
    ...overrides,
  };
}

export function searchRow(overrides: Partial<SearchNoteResult> = {}): SearchNoteResult {
  return {
    id: NOTE_ID,
    project_key: "cortex",
    slug: "pg-cron",
    type: "solution",
    title: "pg_cron basics",
    summary: "Schedule SQL jobs",
    status: "active",
    stale: false,
    token_estimate: 12,
    tags: ["postgres"],
    score: 0.03,
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

/** In-memory CortexStore with call recording. */
export class FakeStore implements CortexStore {
  captures = new Map<string, CaptureRow & { proposal?: unknown; error?: string | null }>();
  attachments = new Map<string, AttachmentRow & { embedding?: number[] | null; error?: string | null }>();
  notes = new Map<string, NoteContent & { embedding?: number[] }>();
  settings: Settings = DEFAULT_SETTINGS;
  projects: ProjectBrief[] = [];
  tags: string[] = [];
  candidates: SearchNoteResult[] = [];
  files = new Map<string, Uint8Array<ArrayBuffer>>();
  searches: Array<{ ownerId: string; params: SearchParams }> = [];

  getCapture(id: string) {
    const row = this.captures.get(id);
    return Promise.resolve(row ? { ...row } : null);
  }
  claimCapture(id: string, from: readonly string[], to: CaptureRow["status"]) {
    const row = this.captures.get(id);
    if (!row || !from.includes(row.status)) return Promise.resolve(false);
    row.status = to;
    return Promise.resolve(true);
  }
  updateCapture(id: string, patch: CapturePatch) {
    const row = this.captures.get(id);
    if (row) Object.assign(row, patch);
    return Promise.resolve();
  }
  getSettings() {
    return Promise.resolve(this.settings);
  }
  listProjects() {
    return Promise.resolve(this.projects);
  }
  topTags(_ownerId: string, limit: number) {
    return Promise.resolve(this.tags.slice(0, limit));
  }
  searchNotes(ownerId: string, params: SearchParams) {
    this.searches.push({ ownerId, params });
    return Promise.resolve(this.candidates);
  }
  getNotes(_ownerId: string, ids: readonly string[]) {
    return Promise.resolve(ids.flatMap((id) => this.notes.get(id) ?? []));
  }
  getNoteById(id: string) {
    const note = this.notes.get(id);
    return Promise.resolve(note ? { ...note } : null);
  }
  download(bucket: string, path: string) {
    const data = this.files.get(`${bucket}/${path}`);
    return data ? Promise.resolve(data) : Promise.reject(new Error(`missing ${bucket}/${path}`));
  }
  getAttachment(id: string) {
    const row = this.attachments.get(id);
    return Promise.resolve(row ? { ...row } : null);
  }
  claimAttachment(id: string, from: readonly string[], to: AttachmentRow["status"]) {
    const row = this.attachments.get(id);
    if (!row || !from.includes(row.status)) return Promise.resolve(false);
    row.status = to;
    return Promise.resolve(true);
  }
  updateAttachment(id: string, patch: AttachmentPatch) {
    const row = this.attachments.get(id);
    if (row) Object.assign(row, patch);
    return Promise.resolve();
  }
  setNoteEmbedding(id: string, contentHash: string | null, embedding: number[]) {
    const note = this.notes.get(id);
    if (!note || note.content_hash !== contentHash) return Promise.resolve(false);
    note.embedding = embedding;
    return Promise.resolve(true);
  }
}

export function webhookRequest(body: unknown, secret = "s3cret"): Request {
  return new Request("http://localhost/fn", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-cortex-webhook-secret": secret },
    body: JSON.stringify(body),
  });
}

export function vector(fill = 0.1): number[] {
  return Array.from({ length: 768 }, () => fill);
}
