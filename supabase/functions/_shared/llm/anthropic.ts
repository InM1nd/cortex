import Anthropic from "npm:@anthropic-ai/sdk@1.16.0";
import { TRIAGE_JSON_SCHEMA } from "../schemas.ts";
import type { TriageResult } from "../schemas.ts";
import { LlmOutputError, parseTriagePayload, TRIAGE_TOOL_NAME } from "./types.ts";
import type { LlmAdapter, TriageInput } from "./types.ts";

/** The slice of the SDK client the adapter uses; tests inject a fake. */
export interface AnthropicMessagesClient {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<{
      content: ReadonlyArray<{ type: string; name?: string; input?: unknown }>;
      stop_reason: string | null;
    }>;
  };
}

export interface AnthropicAdapterOptions {
  apiKey?: string;
  client?: AnthropicMessagesClient;
  maxTokens?: number;
}

export function createAnthropicAdapter(options: AnthropicAdapterOptions): LlmAdapter {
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

      if (response.stop_reason === "refusal") throw new LlmOutputError("anthropic declined the request");
      if (response.stop_reason === "max_tokens") throw new LlmOutputError("anthropic output hit max_tokens");
      const call = response.content.find((block) =>
        block.type === "tool_use" && block.name === TRIAGE_TOOL_NAME
      );
      if (!call) throw new LlmOutputError(`anthropic did not call ${TRIAGE_TOOL_NAME}`);
      return parseTriagePayload("anthropic", call.input);
    },
  };
}
