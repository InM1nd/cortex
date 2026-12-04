import OpenAI from "npm:openai@7.68.0";
import { TRIAGE_JSON_SCHEMA } from "../schemas.ts";
import type { TriageResult } from "../schemas.ts";
import { LlmOutputError, parseJsonText, parseTriagePayload } from "./types.ts";
import type { LlmAdapter, TriageInput } from "./types.ts";

export interface OpenAIChatClient {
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
}

export interface OpenAIAdapterOptions {
  apiKey?: string;
  /** OpenAI-compatible gateway (OpenRouter, OpenCode, local server). */
  baseURL?: string;
  client?: OpenAIChatClient;
}

// reasoning_effort is rejected by non-reasoning models, including many behind compatible gateways.
const REASONING_MODEL = /^(o\d|gpt-5)/;

export function createOpenAIAdapter(options: OpenAIAdapterOptions): LlmAdapter {
  const client: OpenAIChatClient = options.client ??
    new OpenAI({ apiKey: options.apiKey, baseURL: options.baseURL || undefined });

  return {
    provider: "openai",
    async triage(input: TriageInput): Promise<TriageResult> {
      const response = await client.chat.completions.create({
        model: input.model,
        messages: [
          { role: "system", content: input.system },
          { role: "user", content: input.prompt },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "triage_result",
            strict: true,
            schema: TRIAGE_JSON_SCHEMA as unknown as Record<string, unknown>,
          },
        },
        ...(REASONING_MODEL.test(input.model) ? { reasoning_effort: input.effort } : {}),
      });

      const choice = response.choices[0];
      if (!choice) throw new LlmOutputError("openai returned no choices");
      if (choice.message.refusal) throw new LlmOutputError(`openai refused: ${choice.message.refusal}`);
      if (choice.finish_reason === "length") throw new LlmOutputError("openai output hit the token limit");
      return parseTriagePayload("openai", parseJsonText("openai", choice.message.content));
    },
  };
}
