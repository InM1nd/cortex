import { fallbackExtractor } from "../_shared/llm/fallback.ts";
import { createProviderResolver } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createProcessFileHandler } from "./handler.ts";

const db = createServiceClient();
const providersFor = createProviderResolver(db);

Deno.serve(createProcessFileHandler({
  store: createSupabaseStore(db),
  async models(ownerId) {
    const providers = await providersFor(ownerId);
    return { extractor: fallbackExtractor(providers), embedder: providers.gemini };
  },
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
}));
