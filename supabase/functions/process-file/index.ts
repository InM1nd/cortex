import { fallbackExtractor } from "../_shared/llm/fallback.ts";
import { providersFromEnv } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createProcessFileHandler } from "./handler.ts";

const providers = providersFromEnv();

Deno.serve(createProcessFileHandler({
  store: createSupabaseStore(createServiceClient()),
  extractor: fallbackExtractor(providers),
  embedder: providers.gemini,
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
}));
