import OpenAI from "npm:openai@7.68.0";
import { bytesToBase64 } from "../budget.ts";
import { TRIAGE_JSON_SCHEMA } from "../schemas.ts";
import type { TriageResult } from "../schemas.ts";
import { EXTRACT_JSON_SCHEMA, extractPrompt, parseExtractedFile } from "./extract.ts";
import { LlmOutputError, parseJsonText, parseTriagePayload } from "./types.ts";
import type {
  ExtractedFile,
  ExtractFileInput,
  FileExtractor,
  LlmAdapter,
  TranscribeInput,
  Transcriber,
  TriageInput,
} from "./types.ts";

export interface OpenAIClient {
  chat: {
    completions: {
      create(params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming): Promise<{
        choices: ReadonlyArray<{
          finish_reason: string;
          message: { content: string | null; refusal?: string | null };
        }>;
      }>;
    };
  };
  audio: {
    transcriptions: {
      create(params: OpenAI.Audio.TranscriptionCreateParamsNonStreaming<"json">): Promise<{ text: string }>;
    };
  };
}

export type OpenAIAdapter = LlmAdapter & Transcriber & FileExtractor;

export interface OpenAIAdapterOptions {
  apiKey?: string;
  /** OpenAI-compatible gateway (OpenRouter, OpenCode, local server). */
  baseURL?: string;
  client?: OpenAIClient;
}

// reasoning_effort is rejected by non-reasoning models, including many behind compatible gateways.
const REASONING_MODEL = /^(o\d|gpt-[5-9])/;

// The API tells the format from the file name.
const AUDIO_EXTENSION: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mpeg": "mp3",
  "audio/x-wav": "wav",
};

function filePart(input: ExtractFileInput): OpenAI.Chat.ChatCompletionContentPart {
  const url = `data:${input.mimeType};base64,${bytesToBase64(input.data)}`;
  return input.mimeType === "application/pdf"
    ? { type: "file", file: { filename: input.filename, file_data: url } }
    : { type: "image_url", image_url: { url } };
}

export function createOpenAIAdapter(options: OpenAIAdapterOptions): OpenAIAdapter {
  const client: OpenAIClient = options.client ??
    new OpenAI({ apiKey: options.apiKey, baseURL: options.baseURL || undefined });

  async function completeJson(
    model: string,
    effort: TriageInput["effort"],
    messages: OpenAI.Chat.ChatCompletionMessageParam[],
    name: string,
    schema: object,
  ): Promise<string | null> {
    const response = await client.chat.completions.create({
      model,
      messages,
      response_format: {
        type: "json_schema",
        json_schema: { name, strict: true, schema: schema as Record<string, unknown> },
      },
      ...(REASONING_MODEL.test(model) ? { reasoning_effort: effort } : {}),
    });

    const choice = response.choices[0];
    if (!choice) throw new LlmOutputError("openai returned no choices");
    if (choice.message.refusal) throw new LlmOutputError(`openai refused: ${choice.message.refusal}`);
    if (choice.finish_reason === "length") throw new LlmOutputError("openai output hit the token limit");
    return choice.message.content;
  }

  return {
    provider: "openai",
    async triage(input: TriageInput): Promise<TriageResult> {
      const content = await completeJson(
        input.model,
        input.effort,
        [{ role: "system", content: input.system }, { role: "user", content: input.prompt }],
        "triage_result",
        TRIAGE_JSON_SCHEMA,
      );
      return parseTriagePayload("openai", parseJsonText("openai", content));
    },

    // shortcut: no `Speaker 1:` labels for multi-speaker memos, OpenAI's only model with them is
    // being shut down; add them when gpt-transcribe or a successor can diarize.
    async transcribeAudio(input: TranscribeInput): Promise<string> {
      const extension = AUDIO_EXTENSION[input.mimeType] ?? input.mimeType.split("/")[1];
      // One keyword with a line break or angle bracket makes the API reject the whole request.
      const keywords = input.vocabulary.filter((term) => !/[<>\r\n]/.test(term));
      const { text } = await client.audio.transcriptions.create({
        model: input.model,
        file: new File([input.audio], `audio.${extension}`, { type: input.mimeType }),
        response_format: "json",
        prompt: "Dictation that may mix Russian and English, each word in the language it was spoken. " +
          "Clean text with punctuation and paragraphs, without filler sounds.",
        ...(keywords.length > 0 ? { keywords } : {}),
      });
      const transcript = text.trim();
      if (!transcript) throw new LlmOutputError("openai returned an empty transcript");
      return transcript;
    },

    async extractFileContent(input: ExtractFileInput): Promise<ExtractedFile> {
      const content = await completeJson(
        input.model,
        "low",
        [{ role: "user", content: [filePart(input), { type: "text", text: extractPrompt(input.filename) }] }],
        "extracted_file",
        EXTRACT_JSON_SCHEMA,
      );
      return parseExtractedFile("openai", content);
    },
  };
}
