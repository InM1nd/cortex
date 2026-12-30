import { createProviderKeyStore, resolveProviderKeys } from "../providerKeys.ts";
import type { ProviderKeys } from "../providerKeys.ts";
import { optionalEnv } from "../supabase.ts";
import type { SupabaseClient } from "../supabase.ts";
import { createAnthropicAdapter } from "./anthropic.ts";
import type { LlmProviders } from "./fallback.ts";
import { createGeminiAdapter } from "./gemini.ts";
import { createOpenAIAdapter } from "./openai.ts";

const OPENAI_API_URL = "https://api.openai.com/v1";

/** OPENAI_BASE_URL belongs to the server's key: a user's OpenAI key goes to OpenAI, not to the operator's gateway. */
export function openaiBaseUrl(key: NonNullable<ProviderKeys["openai"]>): string {
  return (key.source === "server" && optionalEnv("OPENAI_BASE_URL")) || OPENAI_API_URL;
}

/** Every provider with a key, the user's own first; the ones without are skipped by the fallback chains. */
export function createProviderResolver(service: SupabaseClient): (ownerId: string) => Promise<LlmProviders> {
  const store = createProviderKeyStore(service);
  return async (ownerId) => {
    const { gemini, anthropic, openai } = await resolveProviderKeys(ownerId, optionalEnv, store);
    return {
      gemini: gemini && createGeminiAdapter({ apiKey: gemini.key }),
      anthropic: anthropic && createAnthropicAdapter({ apiKey: anthropic.key }),
      openai: openai && createOpenAIAdapter({ apiKey: openai.key, baseURL: openaiBaseUrl(openai) }),
    };
  };
}
