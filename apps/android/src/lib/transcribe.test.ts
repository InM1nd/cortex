import { afterEach, describe, expect, it, vi } from "vitest";
import type { AsyncStorageLike } from "./secureStorage";
import type { CortexClient } from "./supabase";
import {
  appendDictation,
  loadTranscribeRoute,
  MAX_DICTATION_BYTES,
  refreshTranscribeRoute,
  TRANSCRIBE_ROUTE_KEY,
  TRANSCRIBE_TIMEOUT_MS,
  transcribeRecording,
} from "./transcribe";

function memory(initial: Record<string, string> = {}): AsyncStorageLike {
  const map = new Map(Object.entries(initial));
  return {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => void map.set(key, value),
    removeItem: async (key) => void map.delete(key),
  };
}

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
    const text = await transcribeRecording(fakeClient({ data: { text: " Hi there " }, error: null }, calls), new Uint8Array([1, 2, 3]), memory());
    expect(text).toBe("Hi there");
    expect(calls[0]!.name).toBe("transcribe");
    expect(calls[0]!.options.body).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(calls[0]!.options.body as ArrayBuffer)]).toEqual([1, 2, 3]);
    expect(calls[0]!.options.headers["Content-Type"]).toBe("audio/mp4");
    expect((calls[0]!.options as { timeout?: number }).timeout).toBe(TRANSCRIBE_TIMEOUT_MS);
  });

  it("reports server errors and offline failures", async () => {
    const http = { message: "non-2xx", context: new Response(JSON.stringify({ error: "transcription failed" }), { status: 502 }) };
    await expect(transcribeRecording(fakeClient({ data: null, error: http }), new Uint8Array([1]), memory())).rejects.toThrow("Transcription failed: transcription failed");
    await expect(transcribeRecording(fakeClient({ data: null, error: { message: "fetch failed" } }), new Uint8Array([1]), memory())).rejects.toThrow("Couldn't reach");
    const unauthorized = { message: "non-2xx", context: new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }) };
    await expect(transcribeRecording(fakeClient({ data: null, error: unauthorized }), new Uint8Array([1]), memory())).rejects.toThrow("session has expired");
    const timeout = { message: "aborted", context: Object.assign(new Error("aborted"), { name: "AbortError" }) };
    await expect(transcribeRecording(fakeClient({ data: null, error: timeout }), new Uint8Array([1]), memory())).rejects.toThrow("timed out");
  });

  it("refuses recordings over the server cap without uploading", async () => {
    const calls: unknown[] = [];
    await expect(transcribeRecording(fakeClient({ data: null, error: null }, calls), new Uint8Array(MAX_DICTATION_BYTES + 1), memory())).rejects.toThrow("voice note");
    expect(calls).toHaveLength(0);
  });
});

describe("cloud proxy route", () => {
  const route = { proxy: { url: "https://cortex-transcribe.example.workers.dev", token: "t".repeat(32) }, vocabulary: ["Кортекс", "Tandem"] };
  afterEach(() => vi.unstubAllGlobals());

  it("caches the route from the home server and keeps it when offline", async () => {
    const store = memory();
    await refreshTranscribeRoute(fakeClient({ data: route, error: null }), store);
    expect(await loadTranscribeRoute(store)).toEqual(route);
    await refreshTranscribeRoute(fakeClient({ data: null, error: { message: "fetch failed" } }), store);
    expect(await loadTranscribeRoute(store)).toEqual(route);
  });

  it("sends dictation to the proxy with token and vocabulary, and drops a rejected token", async () => {
    const store = memory({ [TRANSCRIBE_ROUTE_KEY]: JSON.stringify(route) });
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ text: " Привет " }));
    vi.stubGlobal("fetch", fetchMock);
    const calls: unknown[] = [];
    expect(await transcribeRecording(fakeClient({ data: null, error: null }, calls), new Uint8Array([1]), store)).toBe("Привет");
    expect(calls).toHaveLength(0);
    const headers = fetchMock.mock.calls[0]![1].headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${route.proxy.token}`);
    expect(JSON.parse(decodeURIComponent(headers["x-cortex-vocabulary"]!))).toEqual(route.vocabulary);

    vi.stubGlobal("fetch", async () => Response.json({ error: "unauthorized" }, { status: 401 }));
    await expect(transcribeRecording(fakeClient({ data: null, error: null }), new Uint8Array([1]), store)).rejects.toThrow("access changed");
    expect(await loadTranscribeRoute(store)).toBeNull();
  });
});
