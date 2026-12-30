import Anthropic from "npm:@anthropic-ai/sdk@1.16.0";
import { bytesToBase64 } from "../budget.ts";
import { TRIAGE_JSON_SCHEMA } from "../schemas.ts";
import type { TriageResult } from "../schemas.ts";
import { EXTRACT_JSON_SCHEMA, extractPrompt, parseExtractedFile } from "./extract.ts";
import { LlmOutputError, parseTriagePayload, TRIAGE_TOOL_NAME } from "./types.ts";
import type { ExtractedFile, ExtractFileInput, FileExtractor, LlmAdapter, TriageInput } from "./types.ts";

interface AnthropicReply {
  content: ReadonlyArray<{ type: string; name?: string; input?: unknown; text?: string }>;
  stop_reason: string | null;
}

/** The slice of the SDK client the adapter uses; tests inject a fake. */
export interface AnthropicMessagesClient {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<AnthropicReply>;
    stream(params: Anthropic.MessageStreamParams): { finalMessage(): Promise<AnthropicReply> };
  };
}

export interface AnthropicAdapterOptions {
  apiKey?: string;
  client?: AnthropicMessagesClient;
  maxTokens?: number;
}

export type AnthropicAdapter = LlmAdapter & FileExtractor;

/** Requests are capped at 32 MB, and base64 adds a third. */
export const ANTHROPIC_MAX_FILE_BYTES = 23 * 1024 * 1024;
/** A long PDF as Markdown; more would not finish within the worker's 400 s. */
const EXTRACT_MAX_TOKENS = 32_000;

function assertComplete(response: AnthropicReply): void {
  if (response.stop_reason === "refusal") throw new LlmOutputError("anthropic declined the request");
  if (response.stop_reason === "max_tokens") throw new LlmOutputError("anthropic output hit max_tokens");
}

function filePart(input: ExtractFileInput): Anthropic.ContentBlockParam {
  const data = bytesToBase64(input.data);
  if (input.mimeType === "application/pdf") {
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  }
  const media_type = input.mimeType as Anthropic.Base64ImageSource["media_type"];
  return { type: "image", source: { type: "base64", media_type, data } };
}

export function createAnthropicAdapter(options: AnthropicAdapterOptions): AnthropicAdapter {
  const client: AnthropicMessagesClient = options.client ?? new Anthropic({ apiKey: options.apiKey });
  const maxTokens = options.maxTokens ?? 16000;

  return {
    provider: "anthropic",
    async triage(input: TriageInput): Promise<TriageResult> {
      // Current Claude models reject a forced tool_choice; a strict tool plus an explicit
      // instruction keeps the arguments schema-valid, and a missing call is an error below.
      const response = await client.messages.create({
        model: input.model,
        max_tokens: maxTokens,
        system:
          `${input.system}\n\nReturn your answer only by calling the ${TRIAGE_TOOL_NAME} tool exactly once.`,
        messages: [{ role: "user", content: input.prompt }],
        tools: [
          {
            name: TRIAGE_TOOL_NAME,
            description: "Submit the proposed notes for this capture.",
            input_schema: TRIAGE_JSON_SCHEMA as unknown as Anthropic.Tool.InputSchema,
            strict: true,
          },
        ],
        tool_choice: { type: "auto" },
        output_config: { effort: input.effort },
      });

      assertComplete(response);
      const call = response.content.find((block) =>
        block.type === "tool_use" && block.name === TRIAGE_TOOL_NAME
      );
      if (!call) throw new LlmOutputError(`anthropic did not call ${TRIAGE_TOOL_NAME}`);
      return parseTriagePayload("anthropic", call.input);
    },

    async extractFileContent(input: ExtractFileInput): Promise<ExtractedFile> {
      // Streamed because the SDK refuses a plain request with this many output tokens.
      const response = await client.messages.stream({
        model: input.model,
        max_tokens: EXTRACT_MAX_TOKENS,
        messages: [{
          role: "user",
          content: [filePart(input), { type: "text", text: extractPrompt(input.filename) }],
        }],
        output_config: { effort: "low", format: { type: "json_schema", schema: EXTRACT_JSON_SCHEMA } },
      }).finalMessage();
      assertComplete(response);
      const text = response.content.filter((block) => block.type === "text").map((block) => block.text ?? "");
      return parseExtractedFile("anthropic", text.join(""));
    },
  };
}
