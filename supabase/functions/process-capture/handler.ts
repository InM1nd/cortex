import type { Embedder, LlmAdapter, Transcriber } from "../_shared/llm/types.ts";
import { CaptureWebhookSchema } from "../_shared/schemas.ts";
import type { TriageProvider } from "../_shared/schemas.ts";
import { assertOwnedStoragePath } from "../_shared/security.ts";
import type { CortexStore } from "../_shared/store.ts";
import {
  errorMessage,
  json,
  PAYLOAD_TOO_LARGE,
  payloadTooLarge,
  readJson,
  verifyWebhookSecret,
} from "../_shared/supabase.ts";
import {
  buildTriagePrompt,
  buildVocabulary,
  MAX_CANDIDATES,
  sanitizeTriageResult,
} from "../_shared/triage.ts";

export interface CaptureModels {
  /** Adapter for the user's configured provider; throws when its API key is missing. */
  llm(provider: TriageProvider): LlmAdapter;
  transcriber: Transcriber | null;
  embedder: Embedder | null;
}

export interface ProcessCaptureDeps {
  store: CortexStore;
  /** Models behind the owner's API keys, or the server's where the owner has none. */
  models(ownerId: string): Promise<CaptureModels>;
}

export type ProcessCaptureOutcome =
  | { status: "not_found" | "skipped" }
  | { status: "triaging"; next: "triage" }
  | { status: "proposed"; items: number }
  | { status: "failed"; error: string };

const RETRYABLE = ["queued", "failed"] as const;

const AUDIO_MIME: Record<string, string> = {
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  oga: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac",
  amr: "audio/amr",
  "3gp": "audio/3gpp",
};

export function audioMimeType(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return AUDIO_MIME[extension] ?? "audio/mp4";
}

/**
 * One phase per invocation so long memos never hit the wall-clock limit: an audio capture without
 * a transcript is transcribed and handed back as `next: "triage"`; anything with text is triaged.
 */
export async function processCapture(
  captureId: string,
  deps: ProcessCaptureDeps,
): Promise<ProcessCaptureOutcome> {
  const { store } = deps;
  const capture = await store.getCapture(captureId);
  if (!capture) return { status: "not_found" };

  try {
    const models = await deps.models(capture.owner_id);
    if (capture.kind === "audio" && !capture.transcript) {
      if (!capture.audio_path) throw new Error("audio capture has no audio_path");
      if (!models.transcriber) throw new Error("GEMINI_API_KEY is not configured; cannot transcribe audio");
      if (!(await store.claimCapture(capture.id, RETRYABLE, "transcribing"))) return { status: "skipped" };

      const [settings, projects, tags] = await Promise.all([
        store.getSettings(capture.owner_id),
        store.listProjects(capture.owner_id),
        store.topTags(capture.owner_id, 40),
      ]);
      assertOwnedStoragePath(capture.owner_id, capture.audio_path);
      const audio = await store.download("audio", capture.audio_path);
      const transcript = await models.transcriber.transcribeAudio({
        audio,
        mimeType: audioMimeType(capture.audio_path),
        model: settings.transcribe_model,
        vocabulary: buildVocabulary(projects, tags),
        multiSpeaker: settings.multi_speaker,
      });
      await store.updateCapture(capture.id, { transcript, status: "triaging", error: null });
      return { status: "triaging", next: "triage" };
    }

    const text = (capture.transcript ?? capture.raw_text ?? "").trim();
    if (!text) throw new Error("capture has no text to triage");
    if (!(await store.claimCapture(capture.id, [...RETRYABLE, "triaging"], "triaging"))) {
      return { status: "skipped" };
    }

    const [settings, projects, tags] = await Promise.all([
      store.getSettings(capture.owner_id),
      store.listProjects(capture.owner_id),
      store.topTags(capture.owner_id, 50),
    ]);
    const embedding = await embedQuery(models.embedder, text, settings.embed_model);
    const candidates = await store.searchNotes(capture.owner_id, {
      query: text.slice(0, 500),
      embedding,
      statuses: ["active", "proposed", "draft", "inbox"],
      limit: MAX_CANDIDATES,
    });

    const { system, prompt } = buildTriagePrompt({
      text,
      projects,
      candidates,
      tags,
      source: capture.source,
      createdAt: capture.created_at,
    });
    const raw = await models.llm(settings.triage_provider).triage({
      system,
      prompt,
      model: settings.triage_model,
      effort: settings.triage_effort,
    });
    const proposal = sanitizeTriageResult(raw, projects, candidates);
    await store.updateCapture(capture.id, { proposal, status: "proposed", error: null });
    return { status: "proposed", items: proposal.items.length };
  } catch (error) {
    const message = errorMessage(error);
    await store.updateCapture(capture.id, {
      status: "failed",
      error: message,
      retry_count: capture.retry_count + 1,
    });
    return { status: "failed", error: message };
  }
}

// Candidate search still works on full text and trigrams when embeddings are unavailable.
async function embedQuery(embedder: Embedder | null, text: string, model: string): Promise<number[] | null> {
  if (!embedder) return null;
  try {
    return await embedder.embedText(text.slice(0, 8000), { taskType: "RETRIEVAL_QUERY", model });
  } catch (error) {
    console.warn("capture embedding failed, using lexical candidates only:", errorMessage(error));
    return null;
  }
}

export interface HttpDeps extends ProcessCaptureDeps {
  webhookSecret: string | undefined;
  background(task: Promise<unknown>): void;
  /** Starts the triage phase as its own invocation. */
  invokeTriage(captureId: string): Promise<void>;
}

/** Webhook entry: authenticate, acknowledge with 202, process in the background. */
export function createProcessCaptureHandler(deps: HttpDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
    if (!verifyWebhookSecret(req, deps.webhookSecret)) return json({ error: "unauthorized" }, 401);
    const raw = await readJson(req);
    if (raw === PAYLOAD_TOO_LARGE) return payloadTooLarge();
    const body = CaptureWebhookSchema.safeParse(raw);
    if (!body.success) return json({ error: "expected { capture_id: uuid }" }, 400);

    const captureId = body.data.capture_id;
    deps.background(
      processCapture(captureId, deps).then(async (outcome) => {
        if (outcome.status === "triaging") await deps.invokeTriage(captureId);
        return outcome;
      }),
    );
    return json({ accepted: true, capture_id: captureId }, 202);
  };
}
