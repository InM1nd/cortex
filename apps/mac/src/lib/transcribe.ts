import { z } from "zod";
import { defaultStore, readJson, type KeyValueStore } from "./storage.ts";
import type { CortexClient } from "./supabase.ts";

/** Mirrors `MAX_AUDIO_BYTES` in supabase/functions/transcribe; longer memos go as voice notes. */
export const MAX_DICTATION_BYTES = 15 * 1024 * 1024;
/** Upload plus the model; stays under the server's worker timeout (400 s). */
export const TRANSCRIBE_TIMEOUT_MS = 300_000;

const TranscribeResponseSchema = z.object({ text: z.string() });

/** What the home server's `GET /transcribe` hands out: the cloud proxy (null if not set up) and the vocabulary. */
const TranscribeRouteSchema = z.object({
  proxy: z.object({ url: z.url({ protocol: /^https$/ }), token: z.string().min(16) }).nullable(),
  vocabulary: z.array(z.string()).max(200),
});
export type TranscribeRoute = z.infer<typeof TranscribeRouteSchema>;
export const TRANSCRIBE_ROUTE_KEY = "cortex.transcribeRoute";

export function loadTranscribeRoute(store: KeyValueStore = defaultStore()): TranscribeRoute | null {
  const parsed = TranscribeRouteSchema.safeParse(readJson(store, TRANSCRIBE_ROUTE_KEY));
  return parsed.success ? parsed.data : null;
}

/**
 * Caches the cloud proxy while the home server is reachable, so dictation keeps working when it is off.
 * Called when a recording starts: it also boots the home `transcribe` worker (~2.5 s cold) meanwhile.
 */
export async function refreshTranscribeRoute(client: CortexClient, store: KeyValueStore = defaultStore()): Promise<void> {
  try {
    const { data, error } = await client.functions.invoke<unknown>("transcribe", { method: "GET" });
    const parsed = TranscribeRouteSchema.safeParse(data);
    if (!error && parsed.success) store.setItem(TRANSCRIBE_ROUTE_KEY, JSON.stringify(parsed.data));
  } catch {
    // offline: keep the cached route
  }
}

/** Dictation, like Android: through the cloud proxy when known, else the home `transcribe` function. Only text comes back. */
export async function transcribeRecording(
  client: CortexClient,
  bytes: Uint8Array<ArrayBuffer>,
  mime: string,
  store: KeyValueStore = defaultStore(),
): Promise<string> {
  if (bytes.byteLength > MAX_DICTATION_BYTES) throw new Error("Too long to transcribe here (max 15 MB). Send it as a voice note.");
  // An ArrayBuffer body is sent as-is; a Uint8Array would be JSON-serialized.
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const route = loadTranscribeRoute(store);
  if (route?.proxy) return transcribeViaProxy(route.proxy, route.vocabulary, body, mime, store);
  const { data, error } = await client.functions.invoke<unknown>("transcribe", {
    body,
    headers: { "Content-Type": mime },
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
  mime: string,
  store: KeyValueStore,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(proxy.url, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${proxy.token}`,
        "Content-Type": mime,
        "x-cortex-vocabulary": encodeURIComponent(JSON.stringify(vocabulary)),
      },
    });
  } catch (error) {
    const timedOut = (error as { name?: unknown } | null)?.name === "TimeoutError";
    throw new Error(timedOut ? "Transcription timed out" : "Couldn't reach the transcription service");
  }
  const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (response.status === 401) {
    store.removeItem(TRANSCRIBE_ROUTE_KEY); // rotated token: the next try goes home and refreshes it
    throw new Error("Transcription access changed. Try again while your Cortex server is on.");
  }
  if (!response.ok) throw new Error(`Transcription failed: ${typeof data?.error === "string" ? data.error : `status ${response.status}`}`);
  return TranscribeResponseSchema.parse(data).text.trim();
}

async function describeFunctionError(error: { message: string; context?: unknown }): Promise<string> {
  const response = error.context instanceof Response ? error.context : null;
  if (!response) {
    const timedOut = (error.context as { name?: unknown } | undefined)?.name === "AbortError";
    return timedOut ? "Transcription timed out" : "Couldn't reach the server to transcribe";
  }
  if (response.status === 401) return "Your session has expired. Sign in again in Cortex, then retry.";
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
