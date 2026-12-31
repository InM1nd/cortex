import { assert, assertEquals } from "@std/assert";
import { fallbackLlm, fallbackTranscriber } from "../_shared/llm/fallback.ts";
import { fakeProviders, OVERLOADED } from "../_shared/llm/test_providers.ts";
import type {
  Embedder,
  LlmAdapter,
  TranscribeInput,
  Transcriber,
  TriageInput,
} from "../_shared/llm/types.ts";
import { TriageResultSchema } from "../_shared/schemas.ts";
import type { TriageProvider, TriageResult } from "../_shared/schemas.ts";
import {
  CAPTURE_ID,
  captureRow,
  FakeStore,
  OWNER,
  searchRow,
  validItem,
  vector,
  webhookRequest,
} from "../_shared/test_helpers.ts";
import { audioMimeType, createProcessCaptureHandler, processCapture } from "./handler.ts";
import type { CaptureModels, ProcessCaptureDeps } from "./handler.ts";

function fakeLlm(
  result: TriageResult | Error,
  seen: { provider?: TriageProvider; input?: TriageInput } = {},
) {
  return (provider: TriageProvider): LlmAdapter => {
    seen.provider = provider;
    return {
      provider,
      triage(input) {
        seen.input = input;
        return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
      },
    };
  };
}

function fakeTranscriber(text: string, seen: TranscribeInput[] = []): Transcriber {
  return {
    transcribeAudio(input) {
      seen.push(input);
      return Promise.resolve(text);
    },
  };
}

const embedder: Embedder = { embedText: () => Promise.resolve(vector()) };

function deps(store: FakeStore, overrides: Partial<CaptureModels> = {}): ProcessCaptureDeps {
  const models: CaptureModels = {
    llm: fakeLlm(TriageResultSchema.parse({ items: [validItem()] })),
    transcriber: fakeTranscriber("transcript"),
    embedder,
    ...overrides,
  };
  return {
    store,
    models(ownerId) {
      assertEquals(ownerId, OWNER);
      return Promise.resolve(models);
    },
  };
}

Deno.test("text capture: triages to proposed with candidates from search", async () => {
  const store = new FakeStore();
  store.captures.set(CAPTURE_ID, captureRow());
  store.projects = [{ key: "cortex", title: "Cortex", summary: null, aliases: [] }];
  const candidate = searchRow();
  store.candidates = [candidate];
  store.tags = Array.from({ length: 60 }, (_, i) => `tag-${i}`);
  const seen: { provider?: TriageProvider; input?: TriageInput } = {};
  const llm = fakeLlm(
    TriageResultSchema.parse({
      items: [
        validItem({
          project_key: "cortex",
          links: [{ note_id: candidate.id, kind: "relates", reason: "r" }],
        }),
      ],
    }),
    seen,
  );

  const outcome = await processCapture(CAPTURE_ID, deps(store, { llm }));

  assertEquals(outcome, { status: "proposed", items: 1 });
  const row = store.captures.get(CAPTURE_ID)!;
  assertEquals(row.status, "proposed");
  assertEquals(row.error, null);
  assertEquals((row.proposal as TriageResult).items[0]!.links.length, 1);
  assertEquals(seen.provider, "anthropic");
  assertEquals(seen.input?.model, "claude-opus-5-5");
  assertEquals(seen.input?.effort, "low");
  assert(seen.input?.prompt.includes(candidate.id));
  assert(
    seen.input?.prompt.includes(`:\n${store.tags.slice(0, 50).join(", ")}\n`),
    "the top 50 tags are offered",
  );
  assertEquals(store.searches[0]!.ownerId, OWNER);
  assertEquals(store.searches[0]!.params.embedding?.length, 768);
});

Deno.test("audio capture: phase 1 transcribes, phase 2 triages", async () => {
  const store = new FakeStore();
  store.captures.set(
    CAPTURE_ID,
    captureRow({ kind: "audio", raw_text: null, audio_path: `${OWNER}/memo.m4a` }),
  );
  store.files.set(`audio/${OWNER}/memo.m4a`, new Uint8Array([1, 2, 3]));
  store.projects = [{ key: "cortex", title: "Cortex", summary: null, aliases: [] }];
  store.tags = ["supabase", "tandem"];
  const transcribed: TranscribeInput[] = [];
  const d = deps(store, { transcriber: fakeTranscriber("Привет, это мемо про Cortex", transcribed) });

  const first = await processCapture(CAPTURE_ID, d);
  assertEquals(first, { status: "triaging", next: "triage" });
  assertEquals(store.captures.get(CAPTURE_ID)!.status, "triaging");
  assertEquals(store.captures.get(CAPTURE_ID)!.transcript, "Привет, это мемо про Cortex");
  assertEquals(transcribed[0]!.mimeType, "audio/mp4");
  assertEquals(transcribed[0]!.model, "gemini-3.5-flash");
  assertEquals(transcribed[0]!.vocabulary, ["Cortex", "supabase", "tandem"]);
  assertEquals(transcribed[0]!.multiSpeaker, false);

  const second = await processCapture(CAPTURE_ID, d);
  assertEquals(second, { status: "proposed", items: 1 });
  assertEquals(store.captures.get(CAPTURE_ID)!.status, "proposed");
  assertEquals(transcribed.length, 1, "the transcript is not recomputed");
});

Deno.test("failure: LLM error marks the capture failed and counts the retry", async () => {
  const store = new FakeStore();
  store.captures.set(CAPTURE_ID, captureRow({ retry_count: 1 }));
  const outcome = await processCapture(CAPTURE_ID, deps(store, { llm: fakeLlm(new Error("rate limited")) }));
  assertEquals(outcome, { status: "failed", error: "rate limited" });
  const row = store.captures.get(CAPTURE_ID)!;
  assertEquals(row.status, "failed");
  assertEquals(row.error, "rate limited");
  assertEquals(row.retry_count, 2);
});

Deno.test("failure: audio without a Gemini key fails clearly", async () => {
  const store = new FakeStore();
  store.captures.set(CAPTURE_ID, captureRow({ kind: "audio", raw_text: null, audio_path: `${OWNER}/x.m4a` }));
  const outcome = await processCapture(CAPTURE_ID, deps(store, { transcriber: null }));
  assertEquals(outcome.status, "failed");
  assert(store.captures.get(CAPTURE_ID)!.error?.includes("GEMINI_API_KEY"));
});

Deno.test("overload: another model transcribes and triages, retry_count stays put", async () => {
  const store = new FakeStore();
  store.captures.set(CAPTURE_ID, captureRow({ kind: "audio", raw_text: null, audio_path: `${OWNER}/m.m4a` }));
  store.files.set(`audio/${OWNER}/m.m4a`, new Uint8Array([1]));
  const providers = fakeProviders({
    "gpt-transcribe": "memo",
    "gemini-3.8-flash": OVERLOADED,
    "gpt-6.1-terra": JSON.stringify({ items: [validItem()] }),
  }, ["gemini", "anthropic", "openai"]);
  const d = deps(store, { transcriber: fallbackTranscriber(providers), llm: fallbackLlm(providers) });

  assertEquals(await processCapture(CAPTURE_ID, d), { status: "triaging", next: "triage" });
  assertEquals(store.captures.get(CAPTURE_ID)!.transcript, "memo");
  assertEquals(await processCapture(CAPTURE_ID, d), { status: "proposed", items: 1 });
  assertEquals(store.captures.get(CAPTURE_ID)!.retry_count, 0);
  assertEquals(providers.calls, [
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gpt-transcribe",
    "claude-opus-5-5",
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gpt-6.1-terra",
  ]);
});

Deno.test("overload everywhere: one failure, one retry counted, the first error kept", async () => {
  const audio = { kind: "audio", raw_text: null, audio_path: `${OWNER}/m.m4a` } as const;
  for (const row of [captureRow({ retry_count: 1 }), captureRow({ ...audio, retry_count: 1 })]) {
    const store = new FakeStore();
    store.captures.set(CAPTURE_ID, row);
    store.files.set(`audio/${OWNER}/m.m4a`, new Uint8Array([1]));
    const providers = fakeProviders({}, ["gemini", "anthropic", "openai"]);
    const outcome = await processCapture(
      CAPTURE_ID,
      deps(store, { transcriber: fallbackTranscriber(providers), llm: fallbackLlm(providers) }),
    );
    assertEquals(outcome, { status: "failed", error: OVERLOADED.message });
    assertEquals(providers.calls.length, 4);
    assertEquals(store.captures.get(CAPTURE_ID)!.retry_count, 2);
  }
});

Deno.test("failed captures are retried; finished ones are skipped", async () => {
  const store = new FakeStore();
  store.captures.set(CAPTURE_ID, captureRow({ status: "failed", retry_count: 2 }));
  assertEquals((await processCapture(CAPTURE_ID, deps(store))).status, "proposed");

  store.captures.set(CAPTURE_ID, captureRow({ status: "accepted" }));
  assertEquals(await processCapture(CAPTURE_ID, deps(store)), { status: "skipped" });
  assertEquals(await processCapture("00000000-0000-4000-8000-000000000000", deps(store)), {
    status: "not_found",
  });
});

Deno.test("embedding failure falls back to lexical candidate search", async () => {
  const store = new FakeStore();
  store.captures.set(CAPTURE_ID, captureRow());
  const failing: Embedder = { embedText: () => Promise.reject(new Error("quota")) };
  assertEquals((await processCapture(CAPTURE_ID, deps(store, { embedder: failing }))).status, "proposed");
  assertEquals(store.searches[0]!.params.embedding, null);
});

Deno.test("audio mime types come from the file extension", () => {
  assertEquals(audioMimeType("u/a.M4A"), "audio/mp4");
  assertEquals(audioMimeType("u/a.webm"), "audio/webm");
  assertEquals(audioMimeType("u/a.ogg"), "audio/ogg");
  assertEquals(audioMimeType("u/noext"), "audio/mp4");
});

Deno.test("http: authenticates, validates and processes in the background", async () => {
  const store = new FakeStore();
  store.captures.set(CAPTURE_ID, captureRow({ kind: "audio", raw_text: null, audio_path: `${OWNER}/a.m4a` }));
  store.files.set(`audio/${OWNER}/a.m4a`, new Uint8Array([1]));
  const tasks: Promise<unknown>[] = [];
  const triaged: string[] = [];
  const handler = createProcessCaptureHandler({
    ...deps(store),
    webhookSecret: "s3cret",
    background: (task) => tasks.push(task),
    invokeTriage: (id) => {
      triaged.push(id);
      return Promise.resolve();
    },
  });

  assertEquals((await handler(webhookRequest({ capture_id: CAPTURE_ID }, "wrong"))).status, 401);
  assertEquals((await handler(webhookRequest({ capture_id: "nope" }))).status, 400);
  assertEquals((await handler(new Request("http://localhost/fn"))).status, 405);

  const response = await handler(webhookRequest({ capture_id: CAPTURE_ID }));
  assertEquals(response.status, 202);
  await Promise.all(tasks);
  assertEquals(triaged, [CAPTURE_ID], "the transcribe phase hands off to a new triage invocation");
});

Deno.test("http: no webhook secret configured means every call is rejected", async () => {
  const handler = createProcessCaptureHandler({
    ...deps(new FakeStore()),
    webhookSecret: undefined,
    background: () => {},
    invokeTriage: () => Promise.resolve(),
  });
  assertEquals((await handler(webhookRequest({ capture_id: CAPTURE_ID }, ""))).status, 401);
});
