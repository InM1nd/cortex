import { geminiFromEnv, llmFromEnv } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, invokeFunction, optionalEnv, runInBackground } from "../_shared/supabase.ts";
import { createProcessCaptureHandler } from "./handler.ts";

const gemini = geminiFromEnv();

Deno.serve(createProcessCaptureHandler({
  store: createSupabaseStore(createServiceClient()),
  llm: llmFromEnv(gemini),
  transcriber: gemini,
  embedder: gemini,
  webhookSecret: optionalEnv("CORTEX_WEBHOOK_SECRET"),
  background: runInBackground,
  invokeTriage: (captureId) => invokeFunction("process-capture", { capture_id: captureId }),
}));
