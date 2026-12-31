import { z } from "npm:zod@4.6.7";
import {
  AttachmentRowSchema,
  CaptureRowSchema,
  DEFAULT_SETTINGS,
  NoteContentSchema,
  ProjectBriefSchema,
  SearchNoteResultSchema,
  SettingsSchema,
} from "./schemas.ts";
import type {
  AttachmentRow,
  AttachmentStatus,
  CaptureRow,
  CaptureStatus,
  NoteContent,
  NoteStatus,
  NoteType,
  ProjectBrief,
  SearchNoteResult,
  Settings,
  TriageResult,
} from "./schemas.ts";
import type { SupabaseClient } from "./supabase.ts";

export interface CapturePatch {
  status?: CaptureStatus;
  transcript?: string;
  proposal?: TriageResult;
  error?: string | null;
  retry_count?: number;
}

export interface AttachmentPatch {
  status?: AttachmentStatus;
  summary?: string | null;
  extracted_text?: string | null;
  sha256?: string;
  embedding?: number[] | null;
  error?: string | null;
}

export interface SearchParams {
  query: string;
  embedding: number[] | null;
  projectKey?: string | null;
  includeShared?: boolean;
  types?: NoteType[] | null;
  statuses?: NoteStatus[] | null;
  limit?: number;
}

/** Notes reads as one user. The service store scopes by owner; the user store relies on RLS. */
export interface NoteReader {
  searchNotes(ownerId: string, params: SearchParams): Promise<SearchNoteResult[]>;
  getNotes(ownerId: string, ids: readonly string[]): Promise<NoteContent[]>;
}

export interface CortexStore extends NoteReader {
  getCapture(id: string): Promise<CaptureRow | null>;
  /** Moves the capture to `to` only from one of `from`; false when another run got there first. */
  claimCapture(id: string, from: readonly CaptureStatus[], to: CaptureStatus): Promise<boolean>;
  updateCapture(id: string, patch: CapturePatch): Promise<void>;
  getSettings(ownerId: string): Promise<Settings>;
  listProjects(ownerId: string): Promise<ProjectBrief[]>;
  topTags(ownerId: string, limit: number): Promise<string[]>;
  download(bucket: "audio" | "files", path: string): Promise<Uint8Array<ArrayBuffer>>;
  getAttachment(id: string): Promise<AttachmentRow | null>;
  claimAttachment(id: string, from: readonly AttachmentStatus[], to: AttachmentStatus): Promise<boolean>;
  updateAttachment(id: string, patch: AttachmentPatch): Promise<void>;
  getNoteById(id: string): Promise<NoteContent | null>;
  /** Writes the embedding only if the note content is unchanged since `contentHash` was read. */
  setNoteEmbedding(id: string, contentHash: string | null, embedding: number[]): Promise<boolean>;
}

export function toPgVector(values: readonly number[]): string {
  return `[${values.join(",")}]`;
}

const NOTE_CONTENT_COLUMNS =
  "id, owner_id, project_key, slug, type, title, summary, body_md, tags, stale, token_estimate, version, content_hash";
const CAPTURE_COLUMNS =
  "id, owner_id, kind, source, raw_text, audio_path, transcript, status, retry_count, created_at";
const ATTACHMENT_COLUMNS =
  "id, owner_id, storage_path, filename, mime, bytes, sha256, summary, extracted_text, status";

function check<T>(result: { data: T; error: { message: string } | null }, what: string): T {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  return result.data;
}

function rpcSearchArgs(ownerId: string | null, params: SearchParams): Record<string, unknown> {
  return {
    p_query: params.query,
    p_embedding: params.embedding ? toPgVector(params.embedding) : null,
    p_project_key: params.projectKey ?? null,
    p_include_shared: params.includeShared ?? true,
    p_types: params.types ?? null,
    p_statuses: params.statuses === undefined ? ["active", "proposed"] : params.statuses,
    p_limit: params.limit ?? 20,
    p_owner_id: ownerId,
  };
}

async function searchNotes(db: SupabaseClient, ownerId: string | null, params: SearchParams) {
  const data = check(await db.rpc("search_notes", rpcSearchArgs(ownerId, params)), "search_notes");
  return z.array(SearchNoteResultSchema).parse(data ?? []);
}

async function getNotes(db: SupabaseClient, ownerId: string | null, ids: readonly string[]) {
  if (ids.length === 0) return [];
  let query = db.from("notes").select(NOTE_CONTENT_COLUMNS).in("id", [...ids]).is("deleted_at", null);
  if (ownerId) query = query.eq("owner_id", ownerId);
  const rows = z.array(NoteContentSchema).parse(check(await query, "load notes") ?? []);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** Store over the service-role client. Every query filters by owner explicitly. */
export function createSupabaseStore(db: SupabaseClient): CortexStore {
  return {
    async getCapture(id) {
      const data = check(
        await db.from("captures").select(CAPTURE_COLUMNS).eq("id", id).maybeSingle(),
        "load capture",
      );
      return data ? CaptureRowSchema.parse(data) : null;
    },

    async claimCapture(id, from, to) {
      const data = check(
        await db.from("captures").update({ status: to }).eq("id", id).in("status", [...from]).select("id"),
        "claim capture",
      );
      return Array.isArray(data) && data.length === 1;
    },

    async updateCapture(id, patch) {
      check(await db.from("captures").update(patch).eq("id", id), "update capture");
    },

    async getSettings(ownerId) {
      const data = check(
        await db.from("settings").select(
          "triage_provider, triage_model, triage_effort, transcribe_model, embed_model, audio_retention_days, multi_speaker",
        ).eq("owner_id", ownerId).maybeSingle(),
        "load settings",
      );
      return data ? SettingsSchema.parse(data) : DEFAULT_SETTINGS;
    },

    async listProjects(ownerId) {
      const data = check(
        await db.from("projects").select("key, title, summary, aliases").eq("owner_id", ownerId).order("key"),
        "load projects",
      );
      return z.array(ProjectBriefSchema).parse(data ?? []);
    },

    async topTags(ownerId, limit) {
      const data = check(
        await db.from("notes").select("tags").eq("owner_id", ownerId).is("deleted_at", null).order(
          "updated_at",
          {
            ascending: false,
          },
        )
          .limit(1000),
        "load tags",
      );
      const counts = new Map<string, number>();
      for (const row of z.array(z.object({ tags: z.array(z.string()) })).parse(data ?? [])) {
        for (const tag of row.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit)
        .map(([tag]) => tag);
    },

    searchNotes: (ownerId, params) => searchNotes(db, ownerId, params),
    getNotes: (ownerId, ids) => getNotes(db, ownerId, ids),

    async download(bucket, path) {
      const { data, error } = await db.storage.from(bucket).download(path);
      if (error || !data) throw new Error(`download ${bucket}/${path}: ${error?.message ?? "no data"}`);
      return new Uint8Array(await data.arrayBuffer());
    },

    async getAttachment(id) {
      const data = check(
        await db.from("attachments").select(ATTACHMENT_COLUMNS).eq("id", id).maybeSingle(),
        "load attachment",
      );
      return data ? AttachmentRowSchema.parse(data) : null;
    },

    async claimAttachment(id, from, to) {
      const data = check(
        await db.from("attachments").update({ status: to }).eq("id", id).in("status", [...from]).select("id"),
        "claim attachment",
      );
      return Array.isArray(data) && data.length === 1;
    },

    async updateAttachment(id, patch) {
      const { embedding, ...rest } = patch;
      const row = embedding === undefined
        ? rest
        : { ...rest, embedding: embedding ? toPgVector(embedding) : null };
      check(await db.from("attachments").update(row).eq("id", id), "update attachment");
    },

    async getNoteById(id) {
      const data = check(
        await db.from("notes").select(NOTE_CONTENT_COLUMNS).eq("id", id).maybeSingle(),
        "load note",
      );
      return data ? NoteContentSchema.parse(data) : null;
    },

    async setNoteEmbedding(id, contentHash, embedding) {
      let query = db.from("notes").update({ embedding: toPgVector(embedding) }).eq("id", id);
      query = contentHash === null ? query.is("content_hash", null) : query.eq("content_hash", contentHash);
      const data = check(await query.select("id"), "store note embedding");
      return Array.isArray(data) && data.length === 1;
    },
  };
}

/** Reader over a user-JWT client: RLS limits rows to the caller, so no owner filter is added. */
export function createUserNoteReader(db: SupabaseClient): NoteReader {
  return {
    searchNotes: (ownerId, params) => searchNotes(db, ownerId, params),
    getNotes: (_ownerId, ids) => getNotes(db, null, ids),
  };
}
