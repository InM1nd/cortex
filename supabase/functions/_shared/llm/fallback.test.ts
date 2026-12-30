import { assertEquals, assertRejects, assertStrictEquals, assertThrows } from "@std/assert";
import { validItem } from "../test_helpers.ts";
import { ANTHROPIC_MAX_FILE_BYTES } from "./anthropic.ts";
import {
  fallbackExtractor,
  fallbackLlm,
  fallbackTranscriber,
  isOverloadError,
  withFallback,
} from "./fallback.ts";
import { apiError, fakeProviders, OVERLOADED } from "./test_providers.ts";
import { LlmOutputError } from "./types.ts";
import type { ExtractFileInput, TranscribeInput, TriageInput } from "./types.ts";

const PRIMARY = "gemini-3.5-flash";
const LITE = "gemini-3.5-flash-lite";
const FLASH = "gemini-3.8-flash";
const CLAUDE = "claude-opus-5-5";
const GPT = "gpt-6.1-terra";
const GPT_AUDIO = "gpt-transcribe";

const BIG = 15 * 1024 * 1024;
const audio = (size = 3): TranscribeInput => ({
  audio: new Uint8Array(size),
  mimeType: "audio/mp4",
  model: PRIMARY,
  vocabulary: [],
  multiSpeaker: false,
});
const file = (mimeType = "application/pdf", size = 3): ExtractFileInput => ({
  data: new Uint8Array(size),
  mimeType,
  filename: "a.pdf",
  model: PRIMARY,
});
const triage: TriageInput = { system: "s", prompt: "p", model: PRIMARY, effort: "low" };
const EXTRACTED = JSON.stringify({ summary: "S", extracted_text: "T" });
const TRIAGED = JSON.stringify({ items: [validItem()] });

Deno.test("isOverloadError: HTTP status decides, text only when there is no status", () => {
  for (const status of [408, 429, 500, 502, 503, 504, 529]) {
    assertEquals(isOverloadError(apiError(status)), true, String(status));
  }
  for (const status of [400, 401, 403, 404, 413, 422]) {
    assertEquals(isOverloadError(apiError(status, "high demand UNAVAILABLE")), false, String(status));
  }
  for (const text of ["UNAVAILABLE", "RESOURCE_EXHAUSTED", "overloaded_error", "Overloaded", "high demand"]) {
    assertEquals(isOverloadError(apiError(undefined, `x ${text} y`)), true, text);
  }
  assertEquals(isOverloadError(new Error("model is unavailable to new users")), false);
  assertEquals(isOverloadError(new LlmOutputError("overloaded")), false);
  assertEquals(isOverloadError(undefined), false);
});

Deno.test("withFallback: calls each model once and logs the one that answered", async () => {
  const calls: string[] = [];
  const attempt = (model: string, result: string | Error) => ({
    provider: "gemini" as const,
    model,
    run: () => {
      calls.push(model);
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
  });
  const logged: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => logged.push(args.join(" "));
  try {
    const result = await withFallback("transcribe", [
      attempt("a", OVERLOADED),
      attempt("a", OVERLOADED),
      attempt("b", "ok"),
      attempt("c", "unused"),
    ]);
    assertEquals(result, "ok");
  } finally {
    console.warn = warn;
  }
  assertEquals(calls, ["a", "b"]);
  assertEquals(logged.at(-1), "transcribe: answered by fallback model gemini/b");
});

Deno.test("transcribe: the first model answers, nothing else is called", async () => {
  const p = fakeProviders({ [PRIMARY]: "text" }, ["gemini", "openai"]);
  assertEquals(await fallbackTranscriber(p)!.transcribeAudio(audio()), "text");
  assertEquals(p.calls, [PRIMARY]);
});

Deno.test("transcribe: free Gemini models first, then OpenAI, never Anthropic", async () => {
  const lite = fakeProviders({ [LITE]: "lite" }, ["gemini", "openai"]);
  assertEquals(await fallbackTranscriber(lite)!.transcribeAudio(audio()), "lite");
  assertEquals(lite.calls, [PRIMARY, LITE]);

  const paid = fakeProviders({ [GPT_AUDIO]: "paid" }, ["gemini", "anthropic", "openai"]);
  assertEquals(await fallbackTranscriber(paid)!.transcribeAudio(audio()), "paid");
  assertEquals(paid.calls, [PRIMARY, LITE, FLASH, GPT_AUDIO]);
});

Deno.test("transcribe: without an OpenAI key the chain ends at Gemini with the first error", async () => {
  const first = apiError(503, "first");
  const p = fakeProviders({ [PRIMARY]: first, [FLASH]: apiError(429, "last") }, ["gemini", "anthropic"]);
  const error = await assertRejects(() => fallbackTranscriber(p)!.transcribeAudio(audio()));
  assertStrictEquals(error, first);
  assertEquals(p.calls, [PRIMARY, LITE, FLASH]);
  assertEquals(fallbackTranscriber(fakeProviders({}, ["openai"])), null, "Gemini stays required");
});

Deno.test("transcribe: a bad request or unusable answer stops the chain", async () => {
  for (const error of [apiError(400), apiError(401), apiError(403), apiError(404)]) {
    const p = fakeProviders({ [PRIMARY]: error }, ["gemini", "openai"]);
    assertStrictEquals(await assertRejects(() => fallbackTranscriber(p)!.transcribeAudio(audio())), error);
    assertEquals(p.calls, [PRIMARY]);
  }
  const empty = fakeProviders({ [PRIMARY]: "  " }, ["gemini", "openai"]);
  await assertRejects(() => fallbackTranscriber(empty)!.transcribeAudio(audio()), LlmOutputError);
  assertEquals(empty.calls, [PRIMARY]);

  // Broken further down the chain: still the first error, the one about the chosen model.
  const later = fakeProviders({ [LITE]: apiError(404) }, ["gemini", "openai"]);
  assertStrictEquals(
    await assertRejects(() => fallbackTranscriber(later)!.transcribeAudio(audio())),
    OVERLOADED,
  );
  assertEquals(later.calls, [PRIMARY, LITE]);
});

Deno.test("transcribe: large audio is uploaded once for all Gemini models and deleted once", async () => {
  const ok = fakeProviders({ [FLASH]: "text" });
  assertEquals(await fallbackTranscriber(ok)!.transcribeAudio(audio(BIG)), "text");
  assertEquals([ok.calls.length, ok.uploads, ok.deleted], [3, 1, ["files/abc"]]);

  const failed = fakeProviders({});
  await assertRejects(() => fallbackTranscriber(failed)!.transcribeAudio(audio(BIG)));
  assertEquals([failed.uploads, failed.deleted], [1, ["files/abc"]]);
});

Deno.test("transcribe: when the upload itself is overloaded, OpenAI takes over", async () => {
  const p = fakeProviders({ [GPT_AUDIO]: "paid" }, ["gemini", "openai"], OVERLOADED);
  assertEquals(await fallbackTranscriber(p)!.transcribeAudio(audio(BIG)), "paid");
  assertEquals([p.calls, p.uploads, p.deleted], [[GPT_AUDIO], 1, []]);
});

Deno.test("extract: Gemini, then Claude, then OpenAI, skipping providers without a key", async () => {
  const cases: Array<[Parameters<typeof fakeProviders>[1], string[]]> = [
    [["gemini", "anthropic", "openai"], [PRIMARY, LITE, FLASH, CLAUDE, GPT]],
    [["gemini", "openai"], [PRIMARY, LITE, FLASH, GPT]],
  ];
  for (const [keys, calls] of cases) {
    const p = fakeProviders({ [GPT]: EXTRACTED }, keys);
    assertEquals(await fallbackExtractor(p)!.extractFileContent(file()), {
      summary: "S",
      extracted_text: "T",
    });
    assertEquals(p.calls, calls);
  }
  const claude = fakeProviders({ [CLAUDE]: EXTRACTED }, ["gemini", "anthropic", "openai"]);
  await fallbackExtractor(claude)!.extractFileContent(file("image/png"));
  assertEquals(claude.calls, [PRIMARY, LITE, FLASH, CLAUDE]);

  const none = fakeProviders({});
  assertStrictEquals(
    await assertRejects(() => fallbackExtractor(none)!.extractFileContent(file())),
    OVERLOADED,
  );
  assertEquals(none.calls, [PRIMARY, LITE, FLASH]);
});

Deno.test("extract: files a paid provider can't take are not sent to it", async () => {
  const heic = fakeProviders({}, ["gemini", "anthropic", "openai"]);
  await assertRejects(() => fallbackExtractor(heic)!.extractFileContent(file("image/heic")));
  assertEquals(heic.calls, [PRIMARY, LITE, FLASH]);

  const big = fakeProviders({ [GPT]: EXTRACTED }, ["gemini", "anthropic", "openai"]);
  await fallbackExtractor(big)!.extractFileContent(file("application/pdf", ANTHROPIC_MAX_FILE_BYTES + 1));
  assertEquals(big.calls, [PRIMARY, LITE, FLASH, GPT]);
  assertEquals([big.uploads, big.deleted.length], [1, 1]);
});

Deno.test("triage: the chosen provider, then Gemini, then the other paid providers", async () => {
  const all = ["gemini", "anthropic", "openai"] as const;

  const gemini = fakeProviders({ [GPT]: TRIAGED }, all);
  assertEquals((await fallbackLlm(gemini)("gemini").triage(triage)).items.length, 1);
  assertEquals(gemini.calls, [PRIMARY, LITE, FLASH, CLAUDE, GPT]);

  const claude = fakeProviders({ [GPT]: TRIAGED }, all);
  await fallbackLlm(claude)("anthropic").triage({ ...triage, model: "claude-sonnet-5-5" });
  assertEquals(claude.calls, ["claude-sonnet-5-5", LITE, FLASH, GPT]);

  const openai = fakeProviders({ [CLAUDE]: TRIAGED }, ["anthropic", "openai"]);
  await fallbackLlm(openai)("openai").triage({ ...triage, model: "gpt-x" });
  assertEquals(openai.calls, ["gpt-x", CLAUDE]);

  assertThrows(() => fallbackLlm(openai)("gemini"), Error, "GEMINI_API_KEY is not configured");
});
