// Mirror of packages/core/src/schemas.ts (subset used by functions). parity.test.ts keeps them in sync.
import { z } from "npm:zod@4.6.7";
import { utf8ByteLength } from "./budget.ts";

export const MAX_NOTE_BYTES = 6000;
export const MAX_INDEX_BYTES = 10000;
export const MAX_SUMMARY_CHARS = 160;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const EMBEDDING_DIMENSIONS = 768;
export const SHARED_PROJECT_KEY = "_shared";

export const NoteTypeSchema = z.enum([
  "idea",
  "task",
  "note",
  "research",
  "solution",
  "pattern",
  "rule",
  "snippet",
  "decision",
  "template",
  "resource",
  "project",
]);
export const NoteStatusSchema = z.enum(["inbox", "proposed", "draft", "active", "done", "archived"]);
export const NoteReuseStatusSchema = z.enum(["unassessed", "proven", "none"]);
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
export const LinkKindSchema = z.enum(["relates", "derived_from", "duplicates", "implements", "supersedes"]);
export const AttachmentStatusSchema = z.enum(["queued", "processing", "ready", "failed"]);
export const TriageProviderSchema = z.enum(["anthropic", "gemini", "openai"]);
export const TriageEffortSchema = z.enum(["low", "medium", "high"]);

export type NoteType = z.infer<typeof NoteTypeSchema>;
export type NoteStatus = z.infer<typeof NoteStatusSchema>;
export type NoteReuseStatus = z.infer<typeof NoteReuseStatusSchema>;
export type CaptureStatus = z.infer<typeof CaptureStatusSchema>;
export type AttachmentStatus = z.infer<typeof AttachmentStatusSchema>;
export type TriageProvider = z.infer<typeof TriageProviderSchema>;
export type TriageEffort = z.infer<typeof TriageEffortSchema>;

export const NoteBodySchema = z.string().refine((body) => utf8ByteLength(body) <= MAX_NOTE_BYTES, {
  message: `body_md must be at most ${MAX_NOTE_BYTES} UTF-8 bytes`,
});

export const TriageProposedLinkSchema = z.object({
  note_id: z.string().min(1),
  kind: LinkKindSchema,
  reason: z.string(),
});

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

export const TriageResultSchema = z.object({
  items: z.array(TriageProposedItemSchema).min(1),
});

export type TriageProposedItem = z.infer<typeof TriageProposedItemSchema>;
export type TriageResult = z.infer<typeof TriageResultSchema>;

/**
 * Provider-neutral JSON Schema for structured output (Anthropic strict tools, OpenAI strict
 * json_schema, Gemini responseJsonSchema). Length and byte limits are not expressible in every
 * dialect, so TriageResultSchema validates them after the call.
 */
export const TRIAGE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "type",
          "project_key",
          "new_project",
          "title",
          "summary",
          "body_md",
          "tags",
          "links",
          "confidence",
        ],
        properties: {
          type: { type: "string", enum: NoteTypeSchema.options },
          project_key: { anyOf: [{ type: "string" }, { type: "null" }] },
          new_project: {
            anyOf: [
              {
                type: "object",
                additionalProperties: false,
                required: ["key", "title"],
                properties: {
                  key: { type: "string", description: "Lowercase Latin kebab-case, at most 80 characters." },
                  title: { type: "string" },
                },
              },
              { type: "null" },
            ],
          },
          title: { type: "string" },
          summary: { type: "string", description: `At most ${MAX_SUMMARY_CHARS} characters.` },
          body_md: { type: "string", description: `Markdown, at most ${MAX_NOTE_BYTES} UTF-8 bytes.` },
          tags: { type: "array", items: { type: "string" } },
          links: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["note_id", "kind", "reason"],
              properties: {
                note_id: { type: "string" },
                kind: { type: "string", enum: LinkKindSchema.options },
                reason: { type: "string" },
              },
            },
          },
          confidence: { type: "number", description: "0 to 1." },
        },
      },
    },
  },
} as const;

const Uuid = z.uuid();

export const SettingsSchema = z.object({
  triage_provider: TriageProviderSchema,
  triage_model: z.string().min(1),
  triage_effort: TriageEffortSchema,
  transcribe_model: z.string().min(1),
  embed_model: z.string().min(1),
  audio_retention_days: z.number().int(),
  multi_speaker: z.boolean(),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  triage_provider: "anthropic",
  triage_model: "claude-opus-5-5",
  triage_effort: "low",
  transcribe_model: "gemini-3.5-flash",
  embed_model: "gemini-embedding-001",
  audio_retention_days: 30,
  multi_speaker: false,
};

export const CaptureRowSchema = z.object({
  id: Uuid,
  owner_id: Uuid,
  kind: CaptureKindSchema,
  source: CaptureSourceSchema,
  raw_text: z.string().nullable(),
  audio_path: z.string().nullable(),
  transcript: z.string().nullable(),
  status: CaptureStatusSchema,
  retry_count: z.number().int(),
  created_at: z.string(),
});
export type CaptureRow = z.infer<typeof CaptureRowSchema>;

export const ProjectBriefSchema = z.object({
  key: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  aliases: z.array(z.string()),
});
export type ProjectBrief = z.infer<typeof ProjectBriefSchema>;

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
  updated_at: z.string(),
});
export type SearchNoteResult = z.infer<typeof SearchNoteResultSchema>;

export const NoteContentSchema = z.object({
  id: Uuid,
  owner_id: Uuid,
  project_key: z.string().nullable(),
  slug: z.string(),
  type: NoteTypeSchema,
  title: z.string(),
  summary: z.string(),
  body_md: z.string(),
  tags: z.array(z.string()),
  stale: z.boolean(),
  token_estimate: z.number().int(),
  version: z.number().int(),
  content_hash: z.string().nullable(),
});
export type NoteContent = z.infer<typeof NoteContentSchema>;

export const AttachmentRowSchema = z.object({
  id: Uuid,
  owner_id: Uuid,
  storage_path: z.string(),
  filename: z.string(),
  mime: z.string(),
  bytes: z.number().int(),
  sha256: z.string().nullable(),
  summary: z.string().nullable(),
  extracted_text: z.string().nullable(),
  status: AttachmentStatusSchema,
});
export type AttachmentRow = z.infer<typeof AttachmentRowSchema>;

export const CaptureWebhookSchema = z.object({ capture_id: Uuid });
export const FileWebhookSchema = z.object({ attachment_id: Uuid });
export const EmbedWebhookSchema = z.union([z.object({ note_id: Uuid }), z.object({ attachment_id: Uuid })]);
