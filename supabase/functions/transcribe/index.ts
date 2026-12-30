import { fallbackTranscriber } from "../_shared/llm/fallback.ts";
import { providersFromEnv } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createUserClient } from "../_shared/supabase.ts";
import { createTranscribeHandler } from "./handler.ts";

Deno.serve(createTranscribeHandler({
  transcriber: fallbackTranscriber(providersFromEnv()),
  async authenticate(jwt) {
    const db = createUserClient(jwt);
    const { data, error } = await db.auth.getUser(jwt);
    if (error || !data.user) return null;
    return { userId: data.user.id, store: createSupabaseStore(db) };
  },
}));
