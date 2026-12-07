import { createPartFromBase64, createPartFromUri, GoogleGenAI, ThinkingLevel } from "npm:@google/genai@3.6.1";
import type {
  EmbedContentParameters,
  GenerateContentParameters,
  Part,
  ThinkingConfig,
  UploadFileParameters,
} from "npm:@google/genai@3.6.1";
import { z } from "npm:zod@4.6.7";
import { bytesToBase64 } from "../budget.ts";
import { EMBEDDING_DIMENSIONS, TRIAGE_JSON_SCHEMA } from "../schemas.ts";
import type { TriageEffort, TriageResult } from "../schemas.ts";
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

export type GeminiAdapter = LlmAdapter & Transcriber & Embedder & FileExtractor;

// Requests are capped at 20 MB including base64 overhead; larger media goes through the Files API.
const INLINE_LIMIT_BYTES = 14 * 1024 * 1024;
export const MAX_EXTRACTED_CHARS = 100_000;

const ExtractedFileSchema = z.object({ summary: z.string(), extracted_text: z.string() });

const EXTRACT_JSON_SCHEMA = {
  type: "object",
  required: ["summary", "extracted_text"],
  properties: {
    summary: { type: "string", description: "One or two sentences, in the document's language." },
    extracted_text: { type: "string", description: "All readable text, in reading order, as Markdown." },
  },
} as const;

export function thinkingConfigFor(model: string, effort: TriageEffort): ThinkingConfig {
  if (model.startsWith("gemini-2.5")) {
    return { thinkingBudget: { low: 1024, medium: 8192, high: -1 }[effort] };
  }
  return {
    thinkingLevel: { low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH }[effort],
  };
}

export function createGeminiAdapter(options: GeminiAdapterOptions): GeminiAdapter {
  const client: GeminiClient = options.client ?? new GoogleGenAI({ apiKey: options.apiKey });
  const defaultEmbedModel = options.embedModel ?? "gemini-embedding-001";

  async function mediaPart(
    data: Uint8Array<ArrayBuffer>,
    mimeType: string,
  ): Promise<{ part: Part; cleanup: () => Promise<void> }> {
    if (data.byteLength <= INLINE_LIMIT_BYTES) {
      return { part: createPartFromBase64(bytesToBase64(data), mimeType), cleanup: async () => {} };
    }
    const file = await client.files.upload({
      file: new Blob([data], { type: mimeType }),
      config: { mimeType },
    });
    if (!file.uri) throw new LlmOutputError("gemini file upload returned no uri");
    const name = file.name;
    return {
      part: createPartFromUri(file.uri, file.mimeType ?? mimeType),
      cleanup: async () => {
        if (name) await client.files.delete({ name }).catch(() => undefined);
      },
    };
  }

  return {
    provider: "gemini",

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

    async transcribeAudio(input: TranscribeInput): Promise<string> {
      const { part, cleanup } = await mediaPart(input.audio, input.mimeType);
      const vocabulary = input.vocabulary.length > 0
        ? `\nNames and terms that may occur, spelled as the speaker writes them: ${
          input.vocabulary.join(", ")
        }.`
        : "";
      const speakers = input.multiSpeaker
        ? "When more than one person speaks, start each turn on a new line with a label like `Speaker 1:` " +
          "(use a name instead once the speakers say it). "
        : "It is one person dictating: no speaker labels. ";
      try {
        const response = await client.models.generateContent({
          model: input.model,
          contents: [
            {
              role: "user",
              parts: [
                part,
                {
                  text:
                    "Transcribe this recording verbatim. The speaker may mix Russian and English: keep every " +
                    "word in the language it was spoken, do not translate, summarize or add commentary. " +
                    "Use punctuation and paragraphs. " + speakers + "Output only the transcript." +
                    vocabulary,
                },
              ],
            },
          ],
        });
        const transcript = response.text?.trim() ?? "";
        if (!transcript) throw new LlmOutputError("gemini returned an empty transcript");
        return transcript;
      } finally {
        await cleanup();
      }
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

    async extractFileContent(input: ExtractFileInput): Promise<ExtractedFile> {
      const { part, cleanup } = await mediaPart(input.data, input.mimeType);
      try {
        const response = await client.models.generateContent({
          model: input.model,
          contents: [
            {
              role: "user",
              parts: [
                part,
                {
                  text: `Extract the content of "${input.filename}". Keep the original language. ` +
                    "Return a short summary and all readable text as Markdown.",
                },
              ],
            },
          ],
          config: { responseMimeType: "application/json", responseJsonSchema: EXTRACT_JSON_SCHEMA },
        });
        const parsed = ExtractedFileSchema.safeParse(parseJsonText("gemini", response.text));
        if (!parsed.success) throw new LlmOutputError("gemini file extraction failed validation");
        return {
          summary: parsed.data.summary.trim().slice(0, 500),
          extracted_text: parsed.data.extracted_text.slice(0, MAX_EXTRACTED_CHARS),
        };
      } finally {
        await cleanup();
      }
    },
  };
}
