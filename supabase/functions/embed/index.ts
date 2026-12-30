import { createProviderResolver } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createChunkStore } from "./chunks.ts";
import { createEmbedHandler } from "./handler.ts";

const db = createServiceClient();
const providersFor = createProviderResolver(db);

Deno.serve(createEmbedHandler({
  store: createSupabaseStore(db),
  chunks: createChunkStore(db),
  embedder: async (ownerId) => (await providersFor(ownerId)).gemini,
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
}));
