import { createPartFromBase64, createPartFromUri, GoogleGenAI, ThinkingLevel } from "npm:@google/genai@3.6.1";
import type {
  EmbedContentParameters,
  GenerateContentParameters,
  Part,
  ThinkingConfig,
  UploadFileParameters,
} from "npm:@google/genai@3.6.1";
import { bytesToBase64 } from "../budget.ts";
import { EMBEDDING_DIMENSIONS, TRIAGE_JSON_SCHEMA } from "../schemas.ts";
import type { TriageEffort, TriageResult } from "../schemas.ts";
import { EXTRACT_JSON_SCHEMA, extractPrompt, parseExtractedFile } from "./extract.ts";
import { transcribePrompt, transcribeThinking } from "./transcribePrompt.ts";
import { LlmOutputError, parseJsonText, parseTriagePayload } from "./types.ts";
import type {
  Embedder,
  EmbedTaskType,
  ExtractedFile,
  ExtractFileInput,
  FileExtractor,
  LlmAdapter,
  TranscribeInput,
  Transcriber,
  TriageInput,
} from "./types.ts";

export interface GeminiClient {
  models: {
    generateContent(params: GenerateContentParameters): Promise<{ text?: string | undefined }>;
    embedContent(params: EmbedContentParameters): Promise<{
      embeddings?: ReadonlyArray<{ values?: number[] }>;
    }>;
  };
  files: {
    upload(params: UploadFileParameters): Promise<{ uri?: string; mimeType?: string; name?: string }>;
    delete(params: { name: string }): Promise<unknown>;
  };
}

export interface GeminiAdapterOptions {
  apiKey?: string;
  client?: GeminiClient;
  embedModel?: string;
}

/** One file for several calls: encoded or uploaded on first use, deleted by `release`. */
export interface GeminiMedia {
  part(): Promise<Part>;
  release(): Promise<void>;
}

export interface GeminiAdapter extends LlmAdapter, Transcriber, Embedder, FileExtractor {
  openMedia(data: Uint8Array<ArrayBuffer>, mimeType: string): GeminiMedia;
  /** With `media` the caller owns the upload and releases it; without, the call does. */
  transcribeAudio(input: TranscribeInput, media?: GeminiMedia): Promise<string>;
  extractFileContent(input: ExtractFileInput, media?: GeminiMedia): Promise<ExtractedFile>;
}

// Requests are capped at 20 MB including base64 overhead; larger media goes through the Files API.
const INLINE_LIMIT_BYTES = 14 * 1024 * 1024;

export function thinkingConfigFor(model: string, effort: TriageEffort): ThinkingConfig {
  if (model.startsWith("gemini-2.5")) {
    return { thinkingBudget: { low: 1024, medium: 8192, high: -1 }[effort] };
  }
  return {
    thinkingLevel: { low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH }[effort],
  };
}

export function transcribeThinkingConfig(model: string): ThinkingConfig | undefined {
  const thinking = transcribeThinking(model);
  if (!thinking || "thinkingBudget" in thinking) return thinking;
  return { thinkingLevel: thinking.thinkingLevel === "MINIMAL" ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW };
}

export function createGeminiAdapter(options: GeminiAdapterOptions): GeminiAdapter {
  const client: GeminiClient = options.client ?? new GoogleGenAI({ apiKey: options.apiKey });
  const defaultEmbedModel = options.embedModel ?? "gemini-embedding-001";

  function openMedia(data: Uint8Array<ArrayBuffer>, mimeType: string): GeminiMedia {
    let uploaded: string | undefined;
    // Kept even when it fails: the upload does not depend on the model, so another one won't fix it.
    let part: Promise<Part> | undefined;

    async function load(): Promise<Part> {
      if (data.byteLength <= INLINE_LIMIT_BYTES) return createPartFromBase64(bytesToBase64(data), mimeType);
      const file = await client.files.upload({
        file: new Blob([data], { type: mimeType }),
        config: { mimeType },
      });
      uploaded = file.name;
      if (!file.uri) throw new LlmOutputError("gemini file upload returned no uri");
      return createPartFromUri(file.uri, file.mimeType ?? mimeType);
    }

    return {
      part: () => part ??= load(),
      release: async () => {
        if (uploaded) await client.files.delete({ name: uploaded }).catch(() => undefined);
      },
    };
  }

  async function withPart<T>(
    shared: GeminiMedia | undefined,
    data: Uint8Array<ArrayBuffer>,
    mimeType: string,
    use: (part: Part) => Promise<T>,
  ): Promise<T> {
    const media = shared ?? openMedia(data, mimeType);
    try {
      return await use(await media.part());
    } finally {
      if (!shared) await media.release();
    }
  }

  return {
    provider: "gemini",
    openMedia,

    async triage(input: TriageInput): Promise<TriageResult> {
      const response = await client.models.generateContent({
        model: input.model,
        contents: input.prompt,
        config: {
          systemInstruction: input.system,
          responseMimeType: "application/json",
          responseJsonSchema: TRIAGE_JSON_SCHEMA,
          thinkingConfig: thinkingConfigFor(input.model, input.effort),
        },
      });
      return parseTriagePayload("gemini", parseJsonText("gemini", response.text));
    },

    transcribeAudio(input: TranscribeInput, media?: GeminiMedia): Promise<string> {
      return withPart(media, input.audio, input.mimeType, async (part) => {
        const response = await client.models.generateContent({
          model: input.model,
          contents: [
            {
              role: "user",
              parts: [
                part,
                { text: transcribePrompt(input.vocabulary, input.multiSpeaker) },
              ],
            },
          ],
          config: { thinkingConfig: transcribeThinkingConfig(input.model) },
        });
        const transcript = response.text?.trim() ?? "";
        if (!transcript) throw new LlmOutputError("gemini returned an empty transcript");
        return transcript;
      });
    },

    async embedText(
      text: string,
      embedOptions?: { taskType?: EmbedTaskType; model?: string },
    ): Promise<number[]> {
      const response = await client.models.embedContent({
        model: embedOptions?.model ?? defaultEmbedModel,
        contents: text,
        config: {
          outputDimensionality: EMBEDDING_DIMENSIONS,
          taskType: embedOptions?.taskType ?? "RETRIEVAL_DOCUMENT",
        },
      });
      const values = response.embeddings?.[0]?.values;
      if (!values || values.length !== EMBEDDING_DIMENSIONS) {
        throw new LlmOutputError(
          `gemini embedding has ${values?.length ?? 0} dimensions, expected ${EMBEDDING_DIMENSIONS}`,
        );
      }
      return values;
    },

    extractFileContent(input: ExtractFileInput, media?: GeminiMedia): Promise<ExtractedFile> {
      return withPart(media, input.data, input.mimeType, async (part) => {
        const response = await client.models.generateContent({
          model: input.model,
          contents: [{ role: "user", parts: [part, { text: extractPrompt(input.filename) }] }],
          config: { responseMimeType: "application/json", responseJsonSchema: EXTRACT_JSON_SCHEMA },
        });
        return parseExtractedFile("gemini", response.text);
      });
    },
  };
}
