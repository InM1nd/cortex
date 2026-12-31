import type { Transcriber } from "../_shared/llm/types.ts";
import { PAYLOAD_TOO_LARGE, readBodyLimited } from "../_shared/security.ts";
import type { CortexStore } from "../_shared/store.ts";
import { bearerToken, CORS_HEADERS, errorMessage, json } from "../_shared/supabase.ts";
import { buildVocabulary } from "../_shared/triage.ts";

/** A few minutes of m4a; longer memos go through the voice-note capture path instead. */
export const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

const AUDIO_TYPE = /^audio\/[\w.+-]+$/;

export interface TranscribeCaller {
  userId: string;
  /** Reads through the caller's JWT, so RLS applies. */
  store: Pick<CortexStore, "getSettings" | "listProjects" | "topTags">;
}

export interface TranscribeDeps {
  authenticate(jwt: string): Promise<TranscribeCaller | null>;
  /** Transcriber with the caller's API keys, or the server's; null when there is no Gemini key. */
  transcriber(userId: string): Promise<Transcriber | null>;
}

/**
 * Reads (and drops) an upload before an early error reply. Cancelling it mid-upload aborts the
 * connection, and mobile clients (okhttp) then report a network failure instead of the status.
 */
async function drainBody(req: Request): Promise<void> {
  await readBodyLimited(req, MAX_AUDIO_BYTES);
}

/** Dictation: POST raw audio (`Content-Type: audio/*`) with a user JWT, get `{ text }` back. Nothing is stored. */
export function createTranscribeHandler(deps: TranscribeDeps): (req: Request) => Promise<Response> {
  const reply = (body: unknown, status = 200) => json(body, status, CORS_HEADERS);

  return async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (req.method !== "POST") return reply({ error: "method not allowed" }, 405);

    const jwt = bearerToken(req);
    const caller = jwt ? await deps.authenticate(jwt) : null;
    if (!caller) {
      await drainBody(req);
      return reply({ error: "unauthorized" }, 401);
    }

    const mimeType = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!AUDIO_TYPE.test(mimeType)) {
      await drainBody(req);
      return reply({ error: "expected an audio/* body" }, 400);
    }
    const started = Date.now();
    const audio = await readBodyLimited(req, MAX_AUDIO_BYTES);
    if (audio === PAYLOAD_TOO_LARGE) {
      return reply({ error: `audio too large (max ${MAX_AUDIO_BYTES} bytes)` }, 413);
    }
    if (!audio || audio.byteLength === 0) return reply({ error: "empty audio" }, 400);

    const uploaded = Date.now();
    try {
      const transcriber = await deps.transcriber(caller.userId);
      if (!transcriber) return reply({ error: "transcription is not configured" }, 503);
      const [settings, projects, tags] = await Promise.all([
        caller.store.getSettings(caller.userId),
        caller.store.listProjects(caller.userId),
        caller.store.topTags(caller.userId, 40),
      ]);
      const text = await transcriber.transcribeAudio({
        audio,
        mimeType,
        model: settings.transcribe_model,
        vocabulary: buildVocabulary(projects, tags),
        multiSpeaker: settings.multi_speaker,
      });
      const modelMs = Date.now() - uploaded;
      console.log(`transcribe: ${audio.byteLength} B, upload ${uploaded - started} ms, model ${modelMs} ms`);
      return reply({ text });
    } catch (error) {
      console.error("transcribe failed:", errorMessage(error));
      return reply({ error: "transcription failed" }, 502);
    }
  };
}
