import { geminiFromEnv } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createProcessFileHandler } from "./handler.ts";

const gemini = geminiFromEnv();

Deno.serve(createProcessFileHandler({
  store: createSupabaseStore(createServiceClient()),
  extractor: gemini,
  embedder: gemini,
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
}));
