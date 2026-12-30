import { optionalEnv } from "../supabase.ts";
import { createAnthropicAdapter } from "./anthropic.ts";
import type { LlmProviders } from "./fallback.ts";
import { createGeminiAdapter } from "./gemini.ts";
import type { GeminiAdapter } from "./gemini.ts";
import { createOpenAIAdapter } from "./openai.ts";

export function geminiFromEnv(): GeminiAdapter | null {
  const apiKey = optionalEnv("GEMINI_API_KEY");
  return apiKey ? createGeminiAdapter({ apiKey }) : null;
}

/** Every provider with a key; the ones without are skipped by the fallback chains. */
export function providersFromEnv(): LlmProviders {
  const anthropicKey = optionalEnv("ANTHROPIC_API_KEY");
  const openaiKey = optionalEnv("OPENAI_API_KEY");
  return {
    gemini: geminiFromEnv(),
    anthropic: anthropicKey ? createAnthropicAdapter({ apiKey: anthropicKey }) : null,
    openai: openaiKey
      ? createOpenAIAdapter({ apiKey: openaiKey, baseURL: optionalEnv("OPENAI_BASE_URL") })
      : null,
  };
}
