import { z } from "zod";
import { utf8ByteLength } from "./budget.ts";
import { MAX_ATTACHMENT_BYTES, MAX_NOTE_BYTES, MAX_SUMMARY_CHARS } from "./constants.ts";

export const CaptureNoteTypeSchema = z.enum(["idea", "task", "note", "research"]);
export const KnowledgeNoteTypeSchema = z.enum([
  "solution",
  "pattern",
  "rule",
  "snippet",
  "decision",
  "template",
  "resource",
]);
export const NoteTypeSchema = z.enum([
  ...CaptureNoteTypeSchema.options,
  ...KnowledgeNoteTypeSchema.options,
  "project",
]);
export const NoteStatusSchema = z.enum(["inbox", "proposed", "draft", "active", "done", "archived"]);
// Whether a done note produced a reusable artifact; null means it was never assessed.
export const NoteReuseStatusSchema = z.enum(["unassessed", "proven", "none"]);
export const NoteOriginSchema = z.enum(["capture", "harvest", "agent", "manual"]);
export const CaptureSourceSchema = z.enum(["android", "mac", "mcp", "share", "tandem"]);
export const CaptureKindSchema = z.enum(["text", "audio"]);
export const CaptureStatusSchema = z.enum([
  "queued",
  "transcribing",
  "triaging",
  "proposed",
  "accepted",
  "discarded",
  "failed",
]);
export const LinkKindSchema = z.enum([
  "relates",
  "derived_from",
  "duplicates",
  "implements",
  "supersedes",
]);
export const LinkCreatorSchema = z.enum(["llm", "user", "agent"]);
export const PromotionStatusSchema = z.enum(["pending", "claimed", "created", "failed"]);
export const AttachmentStatusSchema = z.enum(["queued", "processing", "ready", "failed"]);
/** `value`: one string; `env`: a .env file; `file`: any other file. */
export const SecretKindSchema = z.enum(["value", "env", "file"]);
export const SecretActionSchema = z.enum(["create", "update", "delete", "run", "write", "show", "allow", "deny"]);
export const TriageProviderSchema = z.enum(["anthropic", "gemini", "openai"]);
export const TriageEffortSchema = z.enum(["low", "medium", "high"]);

export type CaptureNoteType = z.infer<typeof CaptureNoteTypeSchema>;
export type KnowledgeNoteType = z.infer<typeof KnowledgeNoteTypeSchema>;
export type NoteType = z.infer<typeof NoteTypeSchema>;
export type NoteStatus = z.infer<typeof NoteStatusSchema>;
export type NoteReuseStatus = z.infer<typeof NoteReuseStatusSchema>;
export type NoteOrigin = z.infer<typeof NoteOriginSchema>;
export type CaptureSource = z.infer<typeof CaptureSourceSchema>;
export type CaptureKind = z.infer<typeof CaptureKindSchema>;
export type CaptureStatus = z.infer<typeof CaptureStatusSchema>;
export type LinkKind = z.infer<typeof LinkKindSchema>;
export type LinkCreator = z.infer<typeof LinkCreatorSchema>;
export type PromotionStatus = z.infer<typeof PromotionStatusSchema>;
export type AttachmentStatus = z.infer<typeof AttachmentStatusSchema>;
export type SecretKind = z.infer<typeof SecretKindSchema>;
export type SecretAction = z.infer<typeof SecretActionSchema>;
export type TriageProvider = z.infer<typeof TriageProviderSchema>;
export type TriageEffort = z.infer<typeof TriageEffortSchema>;

export const NoteBodySchema = z
  .string()
  .refine((body) => utf8ByteLength(body) <= MAX_NOTE_BYTES, {
    message: `body_md must be at most ${MAX_NOTE_BYTES} UTF-8 bytes`,
  });

export const NoteSourceSchema = z.object({
  repo_key: z.string().optional(),
  path: z.string().optional(),
  symbol: z.string().optional(),
  commit: z.string().optional(),
  blob_sha: z.string().optional(),
});
export type NoteSource = z.infer<typeof NoteSourceSchema>;

export const TriageProposedLinkSchema = z.object({
  note_id: z.string().min(1),
  kind: LinkKindSchema,
  reason: z.string(),
});
export type TriageProposedLink = z.infer<typeof TriageProposedLinkSchema>;

/** A project triage suggests creating; nothing is created until the user confirms it in Review. */
export const NewProjectSchema = z.object({
  key: z.string().trim().toLowerCase().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().trim().min(1).max(200),
});
export type NewProject = z.infer<typeof NewProjectSchema>;

export const TriageProposedItemSchema = z.object({
  type: NoteTypeSchema,
  project_key: z.string().min(1).nullable(),
  // Absent in proposals from older servers; a malformed suggestion must not fail the whole capture.
  new_project: NewProjectSchema.nullish().catch(null),
  title: z.string().trim().min(1).max(200),
  summary: z.string().max(MAX_SUMMARY_CHARS),
  body_md: NoteBodySchema,
  tags: z.array(z.string().min(1)),
  links: z.array(TriageProposedLinkSchema),
  confidence: z.number().min(0).max(1),
});
export type TriageProposedItem = z.infer<typeof TriageProposedItemSchema>;

export const TriageResultSchema = z.object({
  items: z.array(TriageProposedItemSchema).min(1),
});
export type TriageResult = z.infer<typeof TriageResultSchema>;

const Uuid = z.uuid();
const Timestamp = z.string().min(1);

export const ProjectSchema = z.object({
  owner_id: Uuid,
  key: z.string().min(1),
  aliases: z.array(z.string()),
  title: z.string(),
  summary: z.string().nullable(),
  stack: z.array(z.string()),
  tabula_entry_path: z.string().nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type Project = z.infer<typeof ProjectSchema>;

export const TandemEnvironmentSchema = z.object({
  owner_id: Uuid,
  environment_key: z.string().min(1),
  label: z.string().nullable(),
  last_seen: Timestamp.nullable(),
});
export type TandemEnvironment = z.infer<typeof TandemEnvironmentSchema>;

export const CaptureSchema = z.object({
  id: Uuid,
  owner_id: Uuid,
  client_id: Uuid,
  source: CaptureSourceSchema,
  kind: CaptureKindSchema,
  raw_text: z.string().nullable(),
  audio_path: z.string().nullable(),
  transcript: z.string().nullable(),
  status: CaptureStatusSchema,
  proposal: TriageResultSchema.nullable(),
  error: z.string().nullable(),
  retry_count: z.number().int().min(0),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type Capture = z.infer<typeof CaptureSchema>;

export const NoteSchema = z.object({
  id: Uuid,
  owner_id: Uuid,
  project_key: z.string().nullable(),
  slug: z.string().min(1),
  type: NoteTypeSchema,
  title: z.string(),
  summary: z.string().max(200),
  body_md: NoteBodySchema,
  tags: z.array(z.string()),
  status: NoteStatusSchema,
  reuse_status: NoteReuseStatusSchema.nullable(),
  origin: NoteOriginSchema,
  capture_id: Uuid.nullable(),
  source: NoteSourceSchema,
  stale: z.boolean(),
  dedupe_key: z.string().nullable(),
  content_hash: z.string().nullable(),
  token_estimate: z.number().int(),
  version: z.number().int().min(1),
  created_at: Timestamp,
  updated_at: Timestamp,
  deleted_at: Timestamp.nullable(),
});
export type Note = z.infer<typeof NoteSchema>;

export const AttachmentSchema = z.object({
  id: Uuid,
  owner_id: Uuid,
  note_id: Uuid.nullable(),
  capture_id: Uuid.nullable(),
  storage_path: z.string().min(1),
  filename: z.string().min(1),
  mime: z.string().min(1),
  bytes: z.number().int().positive().max(MAX_ATTACHMENT_BYTES),
  sha256: z.string().nullable(),
  summary: z.string().nullable(),
  extracted_text: z.string().nullable(),
  status: AttachmentStatusSchema,
  error: z.string().nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const LinkSchema = z
  .object({
    owner_id: Uuid,
    from_id: Uuid,
    to_id: Uuid,
    kind: LinkKindSchema,
    created_by: LinkCreatorSchema,
    confirmed: z.boolean(),
    reason: z.string().nullable(),
    created_at: Timestamp,
  })
  .refine((link) => link.from_id !== link.to_id, { message: "a note cannot link to itself" });
export type Link = z.infer<typeof LinkSchema>;

export const PromotionSchema = z.object({
  id: Uuid,
  owner_id: Uuid,
  note_id: Uuid,
  environment_key: z.string().min(1),
  project_key: z.string().nullable(),
  status: PromotionStatusSchema,
  card_id: z.string().nullable(),
  card_status: z.string().nullable(),
  error: z.string().nullable(),
  created_at: Timestamp,
  claimed_at: Timestamp.nullable(),
  completed_at: Timestamp.nullable(),
  updated_at: Timestamp,
});
export type Promotion = z.infer<typeof PromotionSchema>;

export const SettingsSchema = z.object({
  owner_id: Uuid,
  triage_provider: TriageProviderSchema,
  triage_model: z.string().min(1),
  triage_effort: TriageEffortSchema,
  transcribe_model: z.string().min(1),
  embed_model: z.string().min(1),
  audio_retention_days: z.number().int().min(1),
  multi_speaker: z.boolean(),
  updated_at: Timestamp,
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS = {
  triage_provider: "anthropic",
  triage_model: "claude-opus-5-5",
  triage_effort: "low",
  transcribe_model: "gemini-3.5-flash",
  embed_model: "gemini-embedding-001",
  audio_retention_days: 30,
  multi_speaker: false,
} as const satisfies Omit<Settings, "owner_id" | "updated_at">;

export const SearchNoteResultSchema = z.object({
  id: Uuid,
  project_key: z.string().nullable(),
  slug: z.string(),
  type: NoteTypeSchema,
  title: z.string(),
  summary: z.string(),
  status: NoteStatusSchema,
  stale: z.boolean(),
  token_estimate: z.number().int(),
  tags: z.array(z.string()),
  score: z.number(),
  updated_at: Timestamp,
});
export type SearchNoteResult = z.infer<typeof SearchNoteResultSchema>;
