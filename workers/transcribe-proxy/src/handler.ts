// Cloud dictation proxy: transcribes on Cloudflare (gemini-3.5-transcribe), so dictation keeps working
// while the home server is off. Auth is a dedicated token (not the Supabase
// JWT: those expire after an hour and can't refresh while the server is down). The apps fetch the token
// from the home server's `GET /transcribe` and cache it.
import { Buffer } from "node:buffer";
import {
  TRANSCRIBE_MODEL,
  transcribePrompt,
  transcribeThinking,
} from "../../../supabase/functions/_shared/llm/transcribePrompt.ts";

export interface Env {
  GEMINI_API_KEY: string;
  PROXY_TOKEN: string;
}

/** ponytail: base64 runs on the Worker's CPU budget; ~20 min at 48 kbps. Longer memos go as voice notes. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_TERMS = 100;
const AUDIO_TYPE = /^audio\/[\w.+-]+$/;
const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, x-cortex-vocabulary",
};

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

export function createHandler(
  fetchImpl: typeof fetch = fetch,
): (req: Request, env: Env) => Promise<Response> {
  return async (req, env) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (req.method !== "POST") return reply({ error: "method not allowed" }, 405);

    if (!env.PROXY_TOKEN || !(await sameSecret(bearer(req), env.PROXY_TOKEN))) {
      await readLimited(req); // an unread upload makes okhttp report a network error instead of the status
      return reply({ error: "unauthorized" }, 401);
    }
    const mimeType = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!AUDIO_TYPE.test(mimeType)) {
      await readLimited(req);
      return reply({ error: "expected an audio/* body" }, 400);
    }
    const audio = await readLimited(req);
    if (audio === null) return reply({ error: `audio too large (max ${MAX_AUDIO_BYTES} bytes)` }, 413);
    if (audio.byteLength === 0) return reply({ error: "empty audio" }, 400);

    const data = Buffer.from(audio).toString("base64");
    const terms = vocabulary(req);
    const call = (model: "transcribe" | "flash") =>
      model === "transcribe"
        ? viaTranscribeModel(fetchImpl, env.GEMINI_API_KEY, data, mimeType, terms)
        : viaFlash(fetchImpl, env.GEMINI_API_KEY, data, mimeType, terms);
    let result = await call("transcribe");
    // Fall back to flash on 5xx or endpoint/model rejection; keep 429 as rate-limited.
    if (!("text" in result) && result.status !== 429) result = await call("flash");
    if ("text" in result) return reply({ text: result.text });
    const busy = result.status === 429;
    return reply({ error: busy ? "rate limited, try again in a minute" : "transcription failed" }, 502);
  };
}

type GeminiResult = { status: number; text: string } | { status: number };
const GEMINI = "https://generativelanguage.googleapis.com/v1beta";

/**
 * gemini-3.5-transcribe in `smart` mode drops fillers, stutters and self-corrections itself and kept a
 * steady ~2.5 s on a 20 s memo, while gemini-3.5-flash swung between 1 s and 88 s on the same file.
 */
async function viaTranscribeModel(
  fetchImpl: typeof fetch,
  key: string,
  data: string,
  mimeType: string,
  terms: string[],
): Promise<GeminiResult> {
  const response = await gemini(fetchImpl, key, `${GEMINI}/interactions`, {
    model: "models/gemini-3.5-transcribe",
    input: [{ type: "audio", data, mime_type: mimeType }],
    generation_config: {
      transcription_config: { mode: "smart", ...(terms.length > 0 ? { custom_vocabulary: terms } : {}) },
    },
  });
  if (!response.ok) return { status: response.status };
  const body = (await response.json()) as { steps?: { content?: { text?: string }[] }[] };
  const last = body.steps?.[body.steps.length - 1];
  return { status: 200, text: (last?.content ?? []).map((part) => part.text ?? "").join("").trim() };
}

async function viaFlash(
  fetchImpl: typeof fetch,
  key: string,
  data: string,
  mimeType: string,
  terms: string[],
): Promise<GeminiResult> {
  const response = await gemini(fetchImpl, key, `${GEMINI}/models/${TRANSCRIBE_MODEL}:generateContent`, {
    contents: [{
      role: "user",
      parts: [{ inlineData: { mimeType, data } }, { text: transcribePrompt(terms, false) }],
    }],
    generationConfig: { thinkingConfig: transcribeThinking(TRANSCRIBE_MODEL) },
  });
  if (!response.ok) return { status: response.status };
  const body = (await response.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return {
    status: 200,
    text: (body.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? "").join("").trim(),
  };
}

async function gemini(fetchImpl: typeof fetch, key: string, url: string, body: unknown): Promise<Response> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    console.error(
      `gemini ${url.split("/").pop()} ${response.status}: ${(await response.clone().text()).slice(0, 300)}`,
    );
  }
  return response;
}

function bearer(req: Request): string {
  const header = req.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

/** Constant-time: compares SHA-256 digests, so neither length nor prefix leaks through timing. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return given.length > 0 && diff === 0;
}

/** The body, or null once it passes MAX_AUDIO_BYTES (the declared length is not trusted). */
async function readLimited(req: Request): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_AUDIO_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** `x-cortex-vocabulary`: a URI-encoded JSON array of project names and tags from the app's cache. */
function vocabulary(req: Request): string[] {
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(req.headers.get("x-cortex-vocabulary") ?? "[]"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((term): term is string => typeof term === "string" && term.length <= 80)
      .slice(0, MAX_TERMS);
  } catch {
    return [];
  }
}
