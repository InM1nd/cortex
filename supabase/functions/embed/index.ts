import { geminiFromEnv } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createChunkStore } from "./chunks.ts";
import { createEmbedHandler } from "./handler.ts";

const db = createServiceClient();

Deno.serve(createEmbedHandler({
  store: createSupabaseStore(db),
  chunks: createChunkStore(db),
  embedder: geminiFromEnv(),
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
}));
