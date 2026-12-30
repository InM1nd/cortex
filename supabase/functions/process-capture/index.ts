import { fallbackLlm, fallbackTranscriber } from "../_shared/llm/fallback.ts";
import { providersFromEnv } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, invokeFunction, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createProcessCaptureHandler } from "./handler.ts";

const providers = providersFromEnv();

Deno.serve(createProcessCaptureHandler({
  store: createSupabaseStore(createServiceClient()),
  llm: fallbackLlm(providers),
  transcriber: fallbackTranscriber(providers),
  embedder: providers.gemini,
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
  invokeTriage: (captureId) => invokeFunction("process-capture", { capture_id: captureId }),
}));
