import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "./storage.ts";
import type { CortexClient } from "./supabase.ts";
import {
  appendDictation,
  loadTranscribeRoute,
  MAX_DICTATION_BYTES,
  refreshTranscribeRoute,
  TRANSCRIBE_ROUTE_KEY,
  TRANSCRIBE_TIMEOUT_MS,
  transcribeRecording,
} from "./transcribe.ts";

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

describe("cloud proxy route", () => {
  const route = { proxy: { url: "https://cortex-transcribe.example.workers.dev", token: "t".repeat(32) }, vocabulary: ["Кортекс", "Tandem"] };
  afterEach(() => vi.unstubAllGlobals());

  it("caches the route from the home server and keeps it when offline", async () => {
    const store = memoryStore();
    await refreshTranscribeRoute(fakeClient({ data: route, error: null }), store);
    expect(loadTranscribeRoute(store)).toEqual(route);
    await refreshTranscribeRoute(fakeClient({ data: null, error: { message: "fetch failed" } }), store);
    expect(loadTranscribeRoute(store)).toEqual(route);
    await refreshTranscribeRoute(fakeClient({ data: { proxy: { url: "http://evil.example", token: "x" }, vocabulary: [] }, error: null }), store);
    expect(loadTranscribeRoute(store)).toEqual(route);
  });

  it("sends dictation to the proxy, not the home server, with token and vocabulary", async () => {
    const store = memoryStore({ [TRANSCRIBE_ROUTE_KEY]: JSON.stringify(route) });
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ text: " Привет " }));
    vi.stubGlobal("fetch", fetchMock);
    const calls: Call[] = [];
    const text = await transcribeRecording(fakeClient({ data: null, error: null }, calls), new Uint8Array([1, 2]), "audio/mp4", store);
    expect(text).toBe("Привет");
    expect(calls).toHaveLength(0);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(route.proxy.url);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${route.proxy.token}`);
    expect(JSON.parse(decodeURIComponent(headers["x-cortex-vocabulary"]!))).toEqual(route.vocabulary);
  });

  it("drops a rejected token so the next try goes home", async () => {
    const store = memoryStore({ [TRANSCRIBE_ROUTE_KEY]: JSON.stringify(route) });
    vi.stubGlobal("fetch", async () => Response.json({ error: "unauthorized" }, { status: 401 }));
    await expect(transcribeRecording(fakeClient({ data: null, error: null }), new Uint8Array([1]), "audio/mp4", store)).rejects.toThrow("access changed");
    expect(loadTranscribeRoute(store)).toBeNull();
    vi.stubGlobal("fetch", async () => Response.json({ error: "rate limited, try again in a minute" }, { status: 502 }));
    const again = memoryStore({ [TRANSCRIBE_ROUTE_KEY]: JSON.stringify(route) });
    await expect(transcribeRecording(fakeClient({ data: null, error: null }), new Uint8Array([1]), "audio/mp4", again)).rejects.toThrow("rate limited");
  });
});
