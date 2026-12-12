import { z } from "zod";
import { AUDIO_CONTENT_TYPE } from "./outboxSync";
import type { AsyncStorageLike } from "./secureStorage";
import type { CortexClient } from "./supabase";

/** Mirrors `MAX_AUDIO_BYTES` in supabase/functions/transcribe; longer memos go as voice notes. */
export const MAX_DICTATION_BYTES = 15 * 1024 * 1024;
/** Upload of a long memo on a slow link plus the model; stays under the server's worker timeout (400 s). */
export const TRANSCRIBE_TIMEOUT_MS = 300_000;

const TranscribeResponseSchema = z.object({ text: z.string() });

/** What the home server's `GET /transcribe` hands out: the cloud proxy (null if not set up) and the vocabulary. */
const TranscribeRouteSchema = z.object({
  proxy: z.object({ url: z.url({ protocol: /^https$/ }), token: z.string().min(16) }).nullable(),
  vocabulary: z.array(z.string()).max(200),
});
export type TranscribeRoute = z.infer<typeof TranscribeRouteSchema>;
/** Kept in chunked secure storage (the vocabulary can pass SecureStore's 2 KB per value). */
export const TRANSCRIBE_ROUTE_KEY = "cortex.transcribeRoute";

export async function loadTranscribeRoute(store: AsyncStorageLike): Promise<TranscribeRoute | null> {
  try {
    const parsed = TranscribeRouteSchema.safeParse(JSON.parse((await store.getItem(TRANSCRIBE_ROUTE_KEY)) ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Caches the cloud proxy while the home server is reachable, so dictation keeps working when it is off.
 * Called when a recording starts: it also boots the home `transcribe` worker (~2.5 s cold) meanwhile.
 */
export async function refreshTranscribeRoute(client: CortexClient, store: AsyncStorageLike): Promise<void> {
  try {
    const { data, error } = await client.functions.invoke<unknown>("transcribe", { method: "GET" });
    const parsed = TranscribeRouteSchema.safeParse(data);
    if (!error && parsed.success) await store.setItem(TRANSCRIBE_ROUTE_KEY, JSON.stringify(parsed.data));
  } catch {
    // offline: keep the cached route
  }
}

/** Dictation: through the cloud proxy when known, else the home `transcribe` function. Only text comes back. */
export async function transcribeRecording(client: CortexClient, bytes: Uint8Array<ArrayBuffer>, store: AsyncStorageLike): Promise<string> {
  if (bytes.byteLength > MAX_DICTATION_BYTES) throw new Error("Too long to transcribe here (max 15 MB). Send it as a voice note.");
  // An ArrayBuffer body is sent as-is; a Uint8Array would be JSON-serialized.
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const route = await loadTranscribeRoute(store);
  if (route?.proxy) return transcribeViaProxy(route.proxy, route.vocabulary, body, store);
  const { data, error } = await client.functions.invoke<unknown>("transcribe", {
    body,
    headers: { "Content-Type": AUDIO_CONTENT_TYPE },
    timeout: TRANSCRIBE_TIMEOUT_MS,
  });
  if (error) throw new Error(await describeFunctionError(error));
  return TranscribeResponseSchema.parse(data).text.trim();
}

/** ponytail: no fallback to the home server: if the proxy fails, "Send as voice note" is the way out. */
async function transcribeViaProxy(
  proxy: { url: string; token: string },
  vocabulary: string[],
  body: ArrayBuffer,
  store: AsyncStorageLike,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(proxy.url, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${proxy.token}`,
        "Content-Type": AUDIO_CONTENT_TYPE,
        "x-cortex-vocabulary": encodeURIComponent(JSON.stringify(vocabulary)),
      },
    });
  } catch (error) {
    const timedOut = (error as { name?: unknown } | null)?.name === "TimeoutError";
    throw new Error(timedOut ? "Transcription timed out. Try again or send it as a voice note." : "Couldn't reach the transcription service");
  }
  const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (response.status === 401) {
    await store.removeItem(TRANSCRIBE_ROUTE_KEY); // rotated token: the next try goes home and refreshes it
    throw new Error("Transcription access changed. Try again while your Cortex server is on.");
  }
  if (!response.ok) throw new Error(`Transcription failed: ${typeof data?.error === "string" ? data.error : `status ${response.status}`}`);
  return TranscribeResponseSchema.parse(data).text.trim();
}

async function describeFunctionError(error: { message: string; context?: unknown }): Promise<string> {
  const response = error.context instanceof Response ? error.context : null;
  if (!response) {
    const timedOut = (error.context as { name?: unknown } | undefined)?.name === "AbortError";
    return timedOut ? "Transcription timed out. Try again or send it as a voice note." : "Couldn't reach the server to transcribe";
  }
  // The server signed this session out (e.g. a sign-out with global scope elsewhere).
  if (response.status === 401) return "Your session has expired. Sign out and sign in again, then retry.";
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const detail = typeof body?.error === "string" ? body.error : `status ${response.status}`;
  return `Transcription failed: ${detail}`;
}

/** Appends a transcript to what is already typed: a space after text, nothing extra after a line break. */
export function appendDictation(current: string, transcript: string): string {
  if (!current.trim()) return transcript;
  if (/\n[ \t]*$/.test(current)) return current.replace(/[ \t]+$/, "") + transcript;
  return `${current.trimEnd()} ${transcript}`;
}
