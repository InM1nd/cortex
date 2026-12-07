import { z } from "zod";
import { AUDIO_CONTENT_TYPE } from "./outboxSync";
import type { CortexClient } from "./supabase";

/** Mirrors `MAX_AUDIO_BYTES` in supabase/functions/transcribe; longer memos go as voice notes. */
export const MAX_DICTATION_BYTES = 15 * 1024 * 1024;

const TranscribeResponseSchema = z.object({ text: z.string() });

/** Dictation: the recording goes to the `transcribe` function and only text comes back (nothing is stored). */
export async function transcribeRecording(client: CortexClient, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (bytes.byteLength > MAX_DICTATION_BYTES) throw new Error("Too long to transcribe here (max 15 MB). Send it as a voice note.");
  // An ArrayBuffer body is sent as-is; a Uint8Array would be JSON-serialized.
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const { data, error } = await client.functions.invoke<unknown>("transcribe", {
    body,
    headers: { "Content-Type": AUDIO_CONTENT_TYPE },
  });
  if (error) throw new Error(await describeFunctionError(error));
  return TranscribeResponseSchema.parse(data).text.trim();
}

async function describeFunctionError(error: { message: string; context?: unknown }): Promise<string> {
  const response = error.context instanceof Response ? error.context : null;
  if (!response) return "Couldn't reach the server to transcribe";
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
