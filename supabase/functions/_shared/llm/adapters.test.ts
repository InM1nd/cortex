import { assert, assertEquals, assertRejects } from "@std/assert";
import type Anthropic from "npm:@anthropic-ai/sdk@1.16.0";
import type OpenAI from "npm:openai@7.68.0";
import type {
  EmbedContentParameters,
  GenerateContentParameters,
  UploadFileParameters,
} from "npm:@google/genai@3.6.1";
import { TRIAGE_JSON_SCHEMA, TriageProposedItemSchema } from "../schemas.ts";
import { validItem, vector } from "../test_helpers.ts";
import { createAnthropicAdapter } from "./anthropic.ts";
import type { AnthropicMessagesClient } from "./anthropic.ts";
import { createGeminiAdapter, thinkingConfigFor, transcribeThinkingConfig } from "./gemini.ts";
import type { GeminiClient } from "./gemini.ts";
import { createOpenAIAdapter } from "./openai.ts";
import type { OpenAIClient } from "./openai.ts";
import { LlmOutputError } from "./types.ts";
import type { TriageInput } from "./types.ts";

const input: TriageInput = { system: "sys", prompt: "capture text", model: "m", effort: "low" };

// ---------------------------------------------------------------- Anthropic
function anthropicClient(
  response: Awaited<ReturnType<AnthropicMessagesClient["messages"]["create"]>>,
  calls: Anthropic.MessageCreateParamsNonStreaming[] = [],
): AnthropicMessagesClient {
  return {
    messages: {
      create(params) {
        calls.push(params);
        return Promise.resolve(response);
      },
      stream(params) {
        calls.push(params as Anthropic.MessageCreateParamsNonStreaming);
        return { finalMessage: () => Promise.resolve(response) };
      },
    },
  };
}

Deno.test("anthropic: parses the submit_triage tool call", async () => {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const adapter = createAnthropicAdapter({
    client: anthropicClient({
      stop_reason: "tool_use",
      content: [
        { type: "thinking" },
        { type: "text" },
        { type: "tool_use", name: "submit_triage", input: { items: [validItem()] } },
      ],
    }, calls),
  });
  const result = await adapter.triage({ ...input, model: "claude-opus-5-5", effort: "medium" });
  assertEquals(result.items[0]?.title, "Retry captures with pg_cron");

  const params = calls[0]!;
  assertEquals(params.model, "claude-opus-5-5");
  assertEquals(params.tool_choice, { type: "auto" });
  assertEquals(params.output_config, { effort: "medium" });
  const tool = params.tools?.[0] as Anthropic.Tool;
  assertEquals(tool.name, "submit_triage");
  assertEquals(tool.strict, true);
  assert(String(params.system).includes("submit_triage"));
});

Deno.test("anthropic: rejects invalid payloads, missing calls and refusals", async () => {
  const bad = createAnthropicAdapter({
    client: anthropicClient({
      stop_reason: "tool_use",
      content: [{
        type: "tool_use",
        name: "submit_triage",
        input: { items: [validItem({ summary: "s".repeat(161) })] },
      }],
    }),
  });
  await assertRejects(() => bad.triage(input), LlmOutputError, "items.0.summary");

  const empty = createAnthropicAdapter({
    client: anthropicClient({
      stop_reason: "tool_use",
      content: [{ type: "tool_use", name: "submit_triage", input: { items: [] } }],
    }),
  });
  await assertRejects(() => empty.triage(input), LlmOutputError, "validation");

  const noCall = createAnthropicAdapter({
    client: anthropicClient({ stop_reason: "end_turn", content: [{ type: "text" }] }),
  });
  await assertRejects(() => noCall.triage(input), LlmOutputError, "did not call");

  const refusal = createAnthropicAdapter({
    client: anthropicClient({ stop_reason: "refusal", content: [] }),
  });
  await assertRejects(() => refusal.triage(input), LlmOutputError, "declined");

  const truncated = createAnthropicAdapter({
    client: anthropicClient({ stop_reason: "max_tokens", content: [] }),
  });
  await assertRejects(() => truncated.triage(input), LlmOutputError, "max_tokens");
});

Deno.test("anthropic: extracts PDFs as documents and pictures as images", async () => {
  const reply = { type: "text", text: JSON.stringify({ summary: " S ", extracted_text: "T" }) };
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const adapter = createAnthropicAdapter({
    client: anthropicClient({ stop_reason: "end_turn", content: [{ type: "thinking" }, reply] }, calls),
  });
  const file = { data: new Uint8Array([1, 2, 3]), filename: "x", model: "claude-opus-5-5" };
  assertEquals(await adapter.extractFileContent({ ...file, mimeType: "application/pdf" }), {
    summary: "S",
    extracted_text: "T",
  });
  await adapter.extractFileContent({ ...file, mimeType: "image/png" });
  const parts = calls.map((call) => (call.messages[0]!.content as Anthropic.ContentBlockParam[])[0]);
  assertEquals(parts, [
    { type: "document", source: { type: "base64", media_type: "application/pdf", data: "AQID" } },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
  ]);
  assertEquals(calls[0]!.output_config?.format?.type, "json_schema");

  const truncated = createAnthropicAdapter({
    client: anthropicClient({ stop_reason: "max_tokens", content: [reply] }),
  });
  await assertRejects(
    () => truncated.extractFileContent({ ...file, mimeType: "image/png" }),
    LlmOutputError,
    "max_tokens",
  );
});

// ---------------------------------------------------------------- OpenAI
function openaiClient(
  content: string | null,
  calls: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming[] = [],
  extra: { refusal?: string | null; finish_reason?: string } = {},
  transcribed: OpenAI.Audio.TranscriptionCreateParamsNonStreaming<"json">[] = [],
): OpenAIClient {
  return {
    chat: {
      completions: {
        create(params) {
          calls.push(params);
          return Promise.resolve({
            choices: [{
              finish_reason: extra.finish_reason ?? "stop",
              message: { content, refusal: extra.refusal ?? null },
            }],
          });
        },
      },
    },
    audio: {
      transcriptions: {
        create(params) {
          transcribed.push(params);
          return Promise.resolve({ text: content ?? "" });
        },
      },
    },
  };
}

Deno.test("openai: parses strict json_schema output", async () => {
  const calls: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming[] = [];
  const adapter = createOpenAIAdapter({
    client: openaiClient(JSON.stringify({ items: [validItem(), validItem({ type: "task" })] }), calls),
  });
  const result = await adapter.triage({ ...input, model: "gpt-5.2", effort: "high" });
  assertEquals(result.items.length, 2);

  const params = calls[0]!;
  assertEquals(params.reasoning_effort, "high");
  assertEquals(params.messages[0], { role: "system", content: "sys" });
  const format = params.response_format as OpenAI.ResponseFormatJSONSchema;
  assertEquals(format.type, "json_schema");
  assertEquals(format.json_schema.strict, true);
});

Deno.test("triage JSON Schema: strict mode lists every property and closes every object", () => {
  const strict = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const schema = node as {
      type?: unknown;
      additionalProperties?: unknown;
      required?: string[];
      properties?: object;
    };
    if (schema.type === "object") {
      assertEquals(schema.additionalProperties, false);
      assertEquals(schema.required, Object.keys(schema.properties ?? {}));
    }
    Object.values(node).forEach(strict);
  };
  strict(TRIAGE_JSON_SCHEMA);
  const item = TRIAGE_JSON_SCHEMA.properties.items.items;
  assertEquals([...item.required].sort(), Object.keys(TriageProposedItemSchema.shape).sort());
});

Deno.test("openai: keeps a suggested new project", async () => {
  const new_project = { key: "murr", title: "Мурр" };
  const adapter = createOpenAIAdapter({
    client: openaiClient(JSON.stringify({ items: [validItem({ new_project })] })),
  });
  assertEquals((await adapter.triage(input)).items[0]!.new_project, new_project);
});

Deno.test("openai: omits reasoning_effort for non-reasoning models", async () => {
  const calls: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming[] = [];
  await createOpenAIAdapter({ client: openaiClient(JSON.stringify({ items: [validItem()] }), calls) })
    .triage({ ...input, model: "gpt-4.1-mini" });
  assertEquals("reasoning_effort" in calls[0]!, false);
});

Deno.test("openai: rejects invalid JSON, schema violations, refusals and truncation", async () => {
  await assertRejects(
    () => createOpenAIAdapter({ client: openaiClient("{not json") }).triage(input),
    LlmOutputError,
    "invalid JSON",
  );
  await assertRejects(
    () => createOpenAIAdapter({ client: openaiClient(null) }).triage(input),
    LlmOutputError,
    "no content",
  );
  await assertRejects(
    () =>
      createOpenAIAdapter({ client: openaiClient(JSON.stringify({ items: [validItem({ confidence: 2 })] })) })
        .triage(input),
    LlmOutputError,
    "confidence",
  );
  await assertRejects(
    () => createOpenAIAdapter({ client: openaiClient(null, [], { refusal: "no" }) }).triage(input),
    LlmOutputError,
    "refused",
  );
  await assertRejects(
    () => createOpenAIAdapter({ client: openaiClient("{", [], { finish_reason: "length" }) }).triage(input),
    LlmOutputError,
    "token limit",
  );
});

Deno.test("openai: transcribes with a named file and only the keywords the API accepts", async () => {
  const seen: OpenAI.Audio.TranscriptionCreateParamsNonStreaming<"json">[] = [];
  const adapter = createOpenAIAdapter({ client: openaiClient("  Привет  ", [], {}, seen) });
  const memo = { audio: new Uint8Array([1]), model: "gpt-transcribe", multiSpeaker: false };
  const transcript = await adapter.transcribeAudio({
    ...memo,
    mimeType: "audio/mp4",
    vocabulary: ["Cortex", "a<b", "two\nlines"],
  });
  await adapter.transcribeAudio({ ...memo, mimeType: "audio/webm", vocabulary: [] });
  assertEquals(transcript, "Привет");
  assertEquals(seen.map((params) => (params.file as File).name), ["audio.m4a", "audio.webm"]);
  assertEquals(seen.map((params) => params.keywords), [["Cortex"], undefined]);

  const empty = createOpenAIAdapter({ client: openaiClient(" ") });
  await assertRejects(
    () => empty.transcribeAudio({ ...memo, mimeType: "audio/mp4", vocabulary: [] }),
    LlmOutputError,
    "empty transcript",
  );
});

Deno.test("openai: extracts PDFs as files and pictures as image URLs", async () => {
  const calls: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming[] = [];
  const adapter = createOpenAIAdapter({
    client: openaiClient(JSON.stringify({ summary: "S", extracted_text: "T" }), calls),
  });
  const file = { data: new Uint8Array([1, 2, 3]), filename: "x.pdf", model: "gpt-6.1-terra" };
  assertEquals(await adapter.extractFileContent({ ...file, mimeType: "application/pdf" }), {
    summary: "S",
    extracted_text: "T",
  });
  await adapter.extractFileContent({ ...file, mimeType: "image/png" });
  const parts = calls.map((call) =>
    (call.messages[0]!.content as OpenAI.Chat.ChatCompletionContentPart[])[0]
  );
  assertEquals(parts, [
    { type: "file", file: { filename: "x.pdf", file_data: "data:application/pdf;base64,AQID" } },
    { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
  ]);
  assertEquals(calls[0]!.reasoning_effort, "low");
});

// ---------------------------------------------------------------- Gemini
interface GeminiCalls {
  generate: GenerateContentParameters[];
  embed: EmbedContentParameters[];
  uploads: UploadFileParameters[];
  deleted: string[];
}

function geminiClient(
  responses: { text?: string; embedding?: number[] },
  calls: GeminiCalls = { generate: [], embed: [], uploads: [], deleted: [] },
): GeminiClient {
  return {
    models: {
      generateContent(params) {
        calls.generate.push(params);
        return Promise.resolve({ text: responses.text });
      },
      embedContent(params) {
        calls.embed.push(params);
        return Promise.resolve({ embeddings: [{ values: responses.embedding }] });
      },
    },
    files: {
      upload(params) {
        calls.uploads.push(params);
        return Promise.resolve({ uri: "https://files/abc", mimeType: "audio/mp4", name: "files/abc" });
      },
      delete({ name }) {
        calls.deleted.push(name);
        return Promise.resolve({});
      },
    },
  };
}

Deno.test("gemini: triage uses responseJsonSchema and validates output", async () => {
  const calls: GeminiCalls = { generate: [], embed: [], uploads: [], deleted: [] };
  const adapter = createGeminiAdapter({
    client: geminiClient({ text: JSON.stringify({ items: [validItem()] }) }, calls),
  });
  const result = await adapter.triage({ ...input, model: "gemini-3.5-flash" });
  assertEquals(result.items[0]?.type, "idea");
  const config = calls.generate[0]!.config!;
  assertEquals(config.responseMimeType, "application/json");
  assertEquals(config.systemInstruction, "sys");
  assertEquals(config.thinkingConfig?.thinkingLevel, "LOW");

  const bad = createGeminiAdapter({
    client: geminiClient({ text: JSON.stringify({ items: [validItem({ type: "memo" })] }) }),
  });
  await assertRejects(() => bad.triage(input), LlmOutputError, "items.0.type");
  const notJson = createGeminiAdapter({ client: geminiClient({ text: "Sure! Here you go" }) });
  await assertRejects(() => notJson.triage(input), LlmOutputError, "invalid JSON");
});

Deno.test("gemini: effort maps to thinking budget (2.5) or level (3.x)", () => {
  assertEquals(thinkingConfigFor("gemini-2.5-pro", "high"), { thinkingBudget: -1 });
  assertEquals(thinkingConfigFor("gemini-2.5-flash", "medium"), { thinkingBudget: 8192 });
  assertEquals(thinkingConfigFor("gemini-3-pro", "low").thinkingLevel, "LOW");
  assertEquals(thinkingConfigFor("gemini-3.5-flash", "high").thinkingLevel, "HIGH");
});

Deno.test("gemini: transcribes inline audio with the custom vocabulary", async () => {
  const calls: GeminiCalls = { generate: [], embed: [], uploads: [], deleted: [] };
  const adapter = createGeminiAdapter({
    client: geminiClient({ text: "  Привет, Cortex и Supabase  " }, calls),
  });
  const transcript = await adapter.transcribeAudio({
    audio: new Uint8Array([1, 2, 3]),
    mimeType: "audio/mp4",
    model: "gemini-3.5-flash",
    vocabulary: ["Cortex", "Tandem"],
    multiSpeaker: false,
  });
  assertEquals(transcript, "Привет, Cortex и Supabase");
  assertEquals(calls.uploads.length, 0);
  const contents = JSON.stringify(calls.generate[0]!.contents);
  assert(contents.includes("AQID"), "audio is sent inline as base64");
  assert(contents.includes("Cortex, Tandem"));
  assert(contents.includes("no speaker labels"), "single speaker is the default");
  assertEquals(calls.generate[0]!.config?.thinkingConfig, transcribeThinkingConfig("gemini-3.5-flash"));
  assertEquals(transcribeThinkingConfig("gemini-3.5-flash")?.thinkingLevel, "MINIMAL");
  assertEquals(transcribeThinkingConfig("gemini-3.5-flash-lite")?.thinkingLevel, "MINIMAL");
  // MINIMAL is an error on 3.8, and 3.7 is routed to it.
  assertEquals(transcribeThinkingConfig("gemini-3.8-flash")?.thinkingLevel, "LOW");
  assertEquals(transcribeThinkingConfig("gemini-3.7-flash")?.thinkingLevel, "LOW");
  assertEquals(transcribeThinkingConfig("gemini-2.5-flash"), { thinkingBudget: 0 });
  assertEquals(transcribeThinkingConfig("gemini-2.5-pro"), undefined);

  const empty = createGeminiAdapter({ client: geminiClient({ text: "   " }) });
  await assertRejects(
    () =>
      empty.transcribeAudio({
        audio: new Uint8Array([1]),
        mimeType: "audio/mp4",
        model: "m",
        vocabulary: [],
        multiSpeaker: false,
      }),
    LlmOutputError,
    "empty transcript",
  );
});

Deno.test("gemini: large audio goes through the Files API and is deleted afterwards", async () => {
  const calls: GeminiCalls = { generate: [], embed: [], uploads: [], deleted: [] };
  const adapter = createGeminiAdapter({ client: geminiClient({ text: "long memo" }, calls) });
  await adapter.transcribeAudio({
    audio: new Uint8Array(15 * 1024 * 1024),
    mimeType: "audio/mp4",
    model: "gemini-3.5-flash",
    vocabulary: [],
    multiSpeaker: true,
  });
  assertEquals(calls.uploads.length, 1);
  assertEquals(calls.deleted, ["files/abc"]);
  assert(JSON.stringify(calls.generate[0]!.contents).includes("https://files/abc"));
  assert(JSON.stringify(calls.generate[0]!.contents).includes("Speaker 1:"), "multi-speaker asks for labels");
});

Deno.test("gemini: embeds to 768 dimensions and rejects other sizes", async () => {
  const calls: GeminiCalls = { generate: [], embed: [], uploads: [], deleted: [] };
  const adapter = createGeminiAdapter({ client: geminiClient({ embedding: vector() }, calls) });
  assertEquals((await adapter.embedText("hello", { taskType: "RETRIEVAL_QUERY" })).length, 768);
  assertEquals(calls.embed[0]!.model, "gemini-embedding-001");
  assertEquals(calls.embed[0]!.config, { outputDimensionality: 768, taskType: "RETRIEVAL_QUERY" });

  const wrong = createGeminiAdapter({ client: geminiClient({ embedding: [1, 2, 3] }) });
  await assertRejects(() => wrong.embedText("hello"), LlmOutputError, "3 dimensions");
});

Deno.test("gemini: extracts PDF/image content as summary + text", async () => {
  const adapter = createGeminiAdapter({
    client: geminiClient({
      text: JSON.stringify({ summary: " Invoice for December ", extracted_text: "# Invoice\nTotal: 10" }),
    }),
  });
  const extracted = await adapter.extractFileContent({
    data: new Uint8Array([37, 80, 68, 70]),
    mimeType: "application/pdf",
    filename: "invoice.pdf",
    model: "gemini-3.5-flash",
  });
  assertEquals(extracted, { summary: "Invoice for December", extracted_text: "# Invoice\nTotal: 10" });

  const bad = createGeminiAdapter({ client: geminiClient({ text: JSON.stringify({ summary: 1 }) }) });
  await assertRejects(
    () =>
      bad.extractFileContent({
        data: new Uint8Array([1]),
        mimeType: "image/png",
        filename: "x.png",
        model: "m",
      }),
    LlmOutputError,
  );
});
