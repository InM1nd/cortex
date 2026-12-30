import { fallbackLlm, fallbackTranscriber } from "../_shared/llm/fallback.ts";
import { createProviderResolver } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, invokeFunction, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createProcessCaptureHandler } from "./handler.ts";

const db = createServiceClient();
const providersFor = createProviderResolver(db);

Deno.serve(createProcessCaptureHandler({
  store: createSupabaseStore(db),
  async models(ownerId) {
    const providers = await providersFor(ownerId);
    return {
      llm: fallbackLlm(providers),
      transcriber: fallbackTranscriber(providers),
      embedder: providers.gemini,
    };
  },
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
  invokeTriage: (captureId) => invokeFunction("process-capture", { capture_id: captureId }),
}));
