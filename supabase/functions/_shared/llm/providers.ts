import type { TriageProvider } from "../schemas.ts";
import { optionalEnv } from "../supabase.ts";
import { createAnthropicAdapter } from "./anthropic.ts";
import { createGeminiAdapter } from "./gemini.ts";
import type { GeminiAdapter } from "./gemini.ts";
import { createOpenAIAdapter } from "./openai.ts";
import type { LlmAdapter } from "./types.ts";

export function geminiFromEnv(): GeminiAdapter | null {
  const apiKey = optionalEnv("GEMINI_API_KEY");
  return apiKey ? createGeminiAdapter({ apiKey }) : null;
}

/** Adapters are built on first use, so a function only needs keys for the providers it calls. */
export function llmFromEnv(gemini: GeminiAdapter | null): (provider: TriageProvider) => LlmAdapter {
  return (provider) => {
    switch (provider) {
      case "anthropic": {
        const apiKey = optionalEnv("ANTHROPIC_API_KEY");
        if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not configured");
        return createAnthropicAdapter({ apiKey });
      }
      case "openai": {
        const apiKey = optionalEnv("OPENAI_API_KEY");
        if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");
        return createOpenAIAdapter({ apiKey, baseURL: optionalEnv("OPENAI_BASE_URL") });
      }
      case "gemini": {
        if (!gemini) throw new Error("GEMINI_API_KEY is not configured");
        return gemini;
      }
    }
  };
}
