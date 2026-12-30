import type { Embedder } from "../_shared/llm/types.ts";
import { EmbedWebhookSchema } from "../_shared/schemas.ts";
import type { CortexStore } from "../_shared/store.ts";
import {
  json,
  PAYLOAD_TOO_LARGE,
  payloadTooLarge,
  readJson,
  verifyWebhookSecret,
} from "../_shared/supabase.ts";
import { chunkText } from "./chunks.ts";
import type { ChunkStore } from "./chunks.ts";

export interface EmbedDeps {
  store: CortexStore;
  /** Required to embed attachments. */
  chunks?: ChunkStore;
  /** Embedder with the owner's Gemini key, or the server's; null when neither is set. */
  embedder(ownerId: string): Promise<Embedder | null>;
}

/** Chunks embedded per run, to stay within the provider's per-minute quota; pg_cron continues the rest. */
export const MAX_CHUNKS_PER_RUN = 20;

export type EmbedOutcome = { status: "not_found" | "stale" | "skipped" | "embedded" };

export function noteEmbeddingText(
  note: { title: string; summary: string; tags: string[]; body_md: string },
): string {
  return `${note.title}\n${note.summary}\n${note.tags.join(" ")}\n\n${note.body_md}`.slice(0, 8000);
}

/** A note nobody has written in. Same rule as cortex_note_is_empty in 0012_search_and_chunks.sql. */
export function isEmptyNote(note: { title: string; summary: string; body_md: string }): boolean {
  return ["", "Untitled", "Untitled note"].includes(note.title.trim()) && !note.summary.trim() &&
    !note.body_md.trim();
}

async function embedderFor(ownerId: string, deps: EmbedDeps): Promise<Embedder | null> {
  const embedder = await deps.embedder(ownerId);
  if (!embedder) console.warn("embedding skipped: GEMINI_API_KEY is not configured");
  return embedder;
}

export async function embedNote(noteId: string, deps: EmbedDeps): Promise<EmbedOutcome> {
  const note = await deps.store.getNoteById(noteId);
  if (!note) return { status: "not_found" };
  if (isEmptyNote(note)) return { status: "skipped" };
  const embedder = await embedderFor(note.owner_id, deps);
  if (!embedder) return { status: "skipped" };
  const settings = await deps.store.getSettings(note.owner_id);
  const embedding = await embedder.embedText(noteEmbeddingText(note), {
    taskType: "RETRIEVAL_DOCUMENT",
    model: settings.embed_model,
  });
  // A newer edit re-triggers this function, so losing the race just means skipping the write.
  const stored = await deps.store.setNoteEmbedding(note.id, note.content_hash, embedding);
  return { status: stored ? "embedded" : "stale" };
}

export async function embedAttachment(attachmentId: string, deps: EmbedDeps): Promise<EmbedOutcome> {
  const attachment = await deps.store.getAttachment(attachmentId);
  if (!attachment) return { status: "not_found" };
  if (attachment.status !== "ready") return { status: "skipped" };
  const embedder = await embedderFor(attachment.owner_id, deps);
  if (!embedder) return { status: "skipped" };
  if (!deps.chunks) throw new Error("no chunk store configured");
  const text = [attachment.summary, attachment.extracted_text].filter((part) => part?.trim()).join("\n\n");
  await deps.chunks.sync(attachment.id, chunkText(text));

  const settings = await deps.store.getSettings(attachment.owner_id);
  // Each embedding is stored as it arrives, so a failed run keeps its progress and the next one resumes.
  for (const chunk of await deps.chunks.pending(attachment.id, MAX_CHUNKS_PER_RUN)) {
    const embedding = await embedder.embedText(`${attachment.filename}\n\n${chunk.content}`, {
      taskType: "RETRIEVAL_DOCUMENT",
      model: settings.embed_model,
    });
    await deps.chunks.setEmbedding(chunk.id, embedding);
  }
  return { status: "embedded" };
}

export interface HttpDeps extends EmbedDeps {
  webhookSecret: string | undefined;
  background(task: Promise<unknown>): void;
}

export function createEmbedHandler(deps: HttpDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
    if (!verifyWebhookSecret(req, deps.webhookSecret)) return json({ error: "unauthorized" }, 401);
    const raw = await readJson(req);
    if (raw === PAYLOAD_TOO_LARGE) return payloadTooLarge();
    const body = EmbedWebhookSchema.safeParse(raw);
    if (!body.success) return json({ error: "expected { note_id } or { attachment_id }" }, 400);
    const task = "note_id" in body.data
      ? embedNote(body.data.note_id, deps)
      : embedAttachment(body.data.attachment_id, deps);
    deps.background(task);
    return json({ accepted: true }, 202);
  };
}
