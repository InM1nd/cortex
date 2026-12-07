import { describe, expect, it } from "vitest";
import type { CortexClient } from "./supabase.ts";
import { appendDictation, MAX_DICTATION_BYTES, TRANSCRIBE_TIMEOUT_MS, transcribeRecording } from "./transcribe.ts";

type Call = { name: string; options: { body: unknown; headers: Record<string, string>; timeout?: number } };

function fakeClient(result: { data: unknown; error: unknown }, calls: Call[] = []): CortexClient {
  return {
    functions: {
      invoke: async (name: string, options: Call["options"]) => {
        calls.push({ name, options });
        return result;
      },
    },
  } as unknown as CortexClient;
}

describe("appendDictation", () => {
  it("inserts, appends after a space, or after a line break", () => {
    expect(appendDictation("", "Hello")).toBe("Hello");
    expect(appendDictation("Buy milk ", "and bread")).toBe("Buy milk and bread");
    expect(appendDictation("Todo:\n", "call Ann")).toBe("Todo:\ncall Ann");
  });
});

describe("transcribeRecording", () => {
  it("posts the raw audio with the recorder's mime type", async () => {
    const calls: Call[] = [];
    const text = await transcribeRecording(fakeClient({ data: { text: " Hi " }, error: null }, calls), new Uint8Array([1, 2]), "audio/mp4");
    expect(text).toBe("Hi");
    expect(calls[0]!.name).toBe("transcribe");
    expect(calls[0]!.options.body).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(calls[0]!.options.body as ArrayBuffer)]).toEqual([1, 2]);
    expect(calls[0]!.options.headers["Content-Type"]).toBe("audio/mp4");
    expect(calls[0]!.options.timeout).toBe(TRANSCRIBE_TIMEOUT_MS);
  });

  it("explains server, session and network failures", async () => {
    const respond = (status: number, error: string) => ({ data: null, error: { message: "non-2xx", context: new Response(JSON.stringify({ error }), { status }) } });
    const bytes = new Uint8Array([1]);
    await expect(transcribeRecording(fakeClient(respond(502, "transcription failed")), bytes, "audio/mp4")).rejects.toThrow("Transcription failed: transcription failed");
    await expect(transcribeRecording(fakeClient(respond(401, "unauthorized")), bytes, "audio/mp4")).rejects.toThrow("session has expired");
    await expect(transcribeRecording(fakeClient({ data: null, error: { message: "fetch failed" } }), bytes, "audio/mp4")).rejects.toThrow("Couldn't reach");
  });

  it("refuses recordings over the server cap without uploading", async () => {
    const calls: Call[] = [];
    await expect(transcribeRecording(fakeClient({ data: null, error: null }, calls), new Uint8Array(MAX_DICTATION_BYTES + 1), "audio/mp4")).rejects.toThrow("voice note");
    expect(calls).toHaveLength(0);
  });
});
