import { assert, assertEquals } from "@std/assert";
import { fallbackTranscriber } from "../_shared/llm/fallback.ts";
import { fakeProviders } from "../_shared/llm/test_providers.ts";
import type { TranscribeInput, Transcriber } from "../_shared/llm/types.ts";
import { FakeStore, OWNER } from "../_shared/test_helpers.ts";
import { createTranscribeHandler, MAX_AUDIO_BYTES } from "./handler.ts";

function setup(transcriber: Transcriber | null = fakeTranscriber([])) {
  const store = new FakeStore();
  store.settings = { ...store.settings, transcribe_model: "gemini-test", multi_speaker: true };
  store.projects = [{ key: "github.com/me/cortex", title: "Cortex", summary: null, aliases: [] }];
  store.tags = ["supabase"];
  const handler = createTranscribeHandler({
    transcriber(userId) {
      assertEquals(userId, OWNER);
      return Promise.resolve(transcriber);
    },
    authenticate: (jwt) => Promise.resolve(jwt === "user-jwt" ? { userId: OWNER, store } : null),
  });
  return handler;
}

function fakeTranscriber(seen: TranscribeInput[], result: string | Error = "Hello Cortex"): Transcriber {
  return {
    transcribeAudio(input) {
      seen.push(input);
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
  };
}

function request(
  body: BodyInit | null,
  { auth = "Bearer user-jwt", type = "audio/mp4" }: { auth?: string | null; type?: string } = {},
): Request {
  return new Request("http://localhost/transcribe", {
    method: "POST",
    headers: { ...(auth ? { Authorization: auth } : {}), ...(type ? { "Content-Type": type } : {}) },
    body,
  });
}

Deno.test("transcribe: rejects missing, forged and anon tokens", async () => {
  const seen: TranscribeInput[] = [];
  const handler = setup(fakeTranscriber(seen));
  assertEquals((await handler(request(new Uint8Array([1]), { auth: null }))).status, 401);
  assertEquals((await handler(request(new Uint8Array([1]), { auth: "Bearer forged" }))).status, 401);
  assertEquals((await handler(request(new Uint8Array([1]), { auth: "Bearer anon-key" }))).status, 401);
  assertEquals(seen.length, 0);
});

Deno.test("transcribe: reads the whole upload before an early 401/400 (no mid-upload abort)", async () => {
  const handler = setup();
  for (const opts of [{ auth: "Bearer forged" }, { type: "application/json" }]) {
    let pulls = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++pulls > 3) return controller.close();
        controller.enqueue(new Uint8Array(64 * 1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = await handler(request(stream, opts));
    assert(response.status === 401 || response.status === 400);
    assertEquals(pulls, 4);
    assertEquals(cancelled, false);
  }
});

Deno.test("transcribe: validates method, content type and body", async () => {
  const handler = setup();
  assertEquals(
    (await handler(new Request("http://localhost/transcribe", { method: "OPTIONS" }))).status,
    204,
  );
  assertEquals(
    (await handler(
      new Request("http://localhost/transcribe", { headers: { Authorization: "Bearer user-jwt" } }),
    ))
      .status,
    405,
  );
  const wrongType = await handler(request("{}", { type: "application/json" }));
  assertEquals(wrongType.status, 400);
  assertEquals((await wrongType.json()).error, "expected an audio/* body");
  assertEquals((await handler(request(new Uint8Array()))).status, 400);
});

Deno.test("transcribe: caps the audio size (declared and streamed)", async () => {
  const seen: TranscribeInput[] = [];
  const handler = setup(fakeTranscriber(seen));
  const declared = await handler(request(new Uint8Array(MAX_AUDIO_BYTES + 1)));
  assertEquals(declared.status, 413);
  // A chunked body has no Content-Length: the stream is counted.
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent > MAX_AUDIO_BYTES) return controller.close();
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const streamed = await handler(request(stream));
  assertEquals(streamed.status, 413);
  assertEquals(seen.length, 0);
});

Deno.test("transcribe: returns the text using the caller's settings and vocabulary", async () => {
  const seen: TranscribeInput[] = [];
  const response = await setup(fakeTranscriber(seen))(
    request(new Uint8Array([1, 2, 3]), { type: "audio/mp4; codecs=mp4a" }),
  );
  assertEquals(response.status, 200);
  assertEquals(await response.json(), { text: "Hello Cortex" });
  assertEquals(response.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals(seen[0]!.mimeType, "audio/mp4");
  assertEquals(seen[0]!.model, "gemini-test");
  assertEquals(seen[0]!.multiSpeaker, true);
  assertEquals(seen[0]!.vocabulary, ["Cortex", "supabase"]);
  assertEquals([...seen[0]!.audio], [1, 2, 3]);
});

Deno.test("transcribe: upstream failure is a 502 without provider details", async () => {
  const failing = await setup(fakeTranscriber([], new Error("gemini 404 key=secret")))(
    request(new Uint8Array([1])),
  );
  assertEquals(failing.status, 502);
  const body = await failing.json();
  assertEquals(body.error, "transcription failed");
  assert(!JSON.stringify(body).includes("secret"));
  assertEquals((await setup(null)(request(new Uint8Array([1])))).status, 503);
});

Deno.test("transcribe: overload falls back to Gemini, then OpenAI; 502 only when every model is busy", async () => {
  const chain = ["gemini-test", "gemini-3.5-flash-lite", "gemini-3.8-flash"];
  const send = (p: ReturnType<typeof fakeProviders>) =>
    setup(fallbackTranscriber(p))(request(new Uint8Array([1])));

  const free = fakeProviders({ "gemini-3.8-flash": "free" }, ["gemini", "openai"]);
  assertEquals(await (await send(free)).json(), { text: "free" });
  assertEquals(free.calls, chain);

  const paid = fakeProviders({ "gpt-transcribe": "paid" }, ["gemini", "openai"]);
  assertEquals(await (await send(paid)).json(), { text: "paid" });
  assertEquals(paid.calls, [...chain, "gpt-transcribe"]);

  const busy = fakeProviders({});
  assertEquals((await send(busy)).status, 502);
  assertEquals(busy.calls, chain);
});
