import { describe, expect, it } from "vitest";
import type { CortexClient } from "./supabase";
import { appendDictation, MAX_DICTATION_BYTES, TRANSCRIBE_TIMEOUT_MS, transcribeRecording } from "./transcribe";

function fakeClient(result: { data: unknown; error: unknown }, calls: unknown[] = []): CortexClient {
  return {
    functions: {
      invoke: async (name: string, options: unknown) => {
        calls.push({ name, options });
        return result;
      },
    },
  } as unknown as CortexClient;
}

describe("appendDictation", () => {
  it("inserts, appends after a space, or after a line break", () => {
    expect(appendDictation("", "Hello")).toBe("Hello");
    expect(appendDictation("  \n", "Hello")).toBe("Hello");
    expect(appendDictation("Buy milk ", "and bread")).toBe("Buy milk and bread");
    expect(appendDictation("Todo:\n", "call Ann")).toBe("Todo:\ncall Ann");
  });
});

describe("transcribeRecording", () => {
  it("posts the raw audio as an ArrayBuffer with an audio content type", async () => {
    const calls: { name: string; options: { body: unknown; headers: Record<string, string> } }[] = [];
    const text = await transcribeRecording(fakeClient({ data: { text: " Hi there " }, error: null }, calls), new Uint8Array([1, 2, 3]));
    expect(text).toBe("Hi there");
    expect(calls[0]!.name).toBe("transcribe");
    expect(calls[0]!.options.body).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(calls[0]!.options.body as ArrayBuffer)]).toEqual([1, 2, 3]);
    expect(calls[0]!.options.headers["Content-Type"]).toBe("audio/mp4");
    expect((calls[0]!.options as { timeout?: number }).timeout).toBe(TRANSCRIBE_TIMEOUT_MS);
  });

  it("reports server errors and offline failures", async () => {
    const http = { message: "non-2xx", context: new Response(JSON.stringify({ error: "transcription failed" }), { status: 502 }) };
    await expect(transcribeRecording(fakeClient({ data: null, error: http }), new Uint8Array([1]))).rejects.toThrow("Transcription failed: transcription failed");
    await expect(transcribeRecording(fakeClient({ data: null, error: { message: "fetch failed" } }), new Uint8Array([1]))).rejects.toThrow("Couldn't reach");
    const unauthorized = { message: "non-2xx", context: new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }) };
    await expect(transcribeRecording(fakeClient({ data: null, error: unauthorized }), new Uint8Array([1]))).rejects.toThrow("session has expired");
    const timeout = { message: "aborted", context: Object.assign(new Error("aborted"), { name: "AbortError" }) };
    await expect(transcribeRecording(fakeClient({ data: null, error: timeout }), new Uint8Array([1]))).rejects.toThrow("timed out");
  });

  it("refuses recordings over the server cap without uploading", async () => {
    const calls: unknown[] = [];
    await expect(transcribeRecording(fakeClient({ data: null, error: null }, calls), new Uint8Array(MAX_DICTATION_BYTES + 1))).rejects.toThrow("voice note");
    expect(calls).toHaveLength(0);
  });
});
