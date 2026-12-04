import { geminiFromEnv } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createEmbedHandler } from "./handler.ts";

Deno.serve(createEmbedHandler({
  store: createSupabaseStore(createServiceClient()),
  embedder: geminiFromEnv(),
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
}));
