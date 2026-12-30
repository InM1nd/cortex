import { createAnthropicAdapter } from "./anthropic.ts";
import type { LlmProviders } from "./fallback.ts";
import { createGeminiAdapter } from "./gemini.ts";
import { createOpenAIAdapter } from "./openai.ts";

/** What the provider SDKs throw: an Error with the HTTP status on it. */
export function apiError(status: number | undefined, message = `status ${status}`): Error {
  return Object.assign(new Error(message), status === undefined ? {} : { status });
}

export const OVERLOADED = apiError(503, '{"error":{"code":503,"status":"UNAVAILABLE"}}');

export interface FakeProviders extends LlmProviders {
  /** Models in the order they were called. */
  calls: string[];
  uploads: number;
  deleted: string[];
}

/**
 * Real adapters over fake SDK clients. `answers` maps a model to its text or error; a model without
 * an entry is overloaded. `keys` lists the providers that have an API key.
 */
export function fakeProviders(
  answers: Record<string, string | Error>,
  keys: ReadonlyArray<"gemini" | "anthropic" | "openai"> = ["gemini"],
  uploadError?: Error,
): FakeProviders {
  const calls: string[] = [];
  // deno-lint-ignore require-await
  const answer = async (model: string): Promise<string> => {
    calls.push(model);
    const result = answers[model] ?? OVERLOADED;
    if (result instanceof Error) throw result;
    return result;
  };
  const fake: FakeProviders = {
    calls,
    uploads: 0,
    deleted: [],
    gemini: null,
    anthropic: null,
    openai: null,
  };
  if (keys.includes("gemini")) {
    fake.gemini = createGeminiAdapter({
      client: {
        models: {
          generateContent: async ({ model }) => ({ text: await answer(model) }),
          embedContent: () => Promise.reject(OVERLOADED),
        },
        files: {
          upload: () => {
            fake.uploads++;
            return uploadError
              ? Promise.reject(uploadError)
              : Promise.resolve({ uri: "https://files/abc", name: "files/abc" });
          },
          delete: ({ name }) => {
            fake.deleted.push(name);
            return Promise.resolve({});
          },
        },
      },
    });
  }
  if (keys.includes("anthropic")) {
    fake.anthropic = createAnthropicAdapter({
      client: {
        messages: {
          create: async ({ model }) => ({
            stop_reason: "tool_use",
            content: [{ type: "tool_use", name: "submit_triage", input: JSON.parse(await answer(model)) }],
          }),
          stream: ({ model }) => ({
            finalMessage: async () => ({
              stop_reason: "end_turn",
              content: [{ type: "text", text: await answer(model) }],
            }),
          }),
        },
      },
    });
  }
  if (keys.includes("openai")) {
    fake.openai = createOpenAIAdapter({
      client: {
        chat: {
          completions: {
            create: async ({ model }) => ({
              choices: [{ finish_reason: "stop", message: { content: await answer(model) } }],
            }),
          },
        },
        audio: { transcriptions: { create: async ({ model }) => ({ text: await answer(model) }) } },
      },
    });
  }
  return fake;
}
