import { fallbackTranscriber } from "../_shared/llm/fallback.ts";
import { createProviderResolver } from "../_shared/llm/providers.ts";
import { createSupabaseStore } from "../_shared/store.ts";
import { createServiceClient, createUserClient } from "../_shared/supabase.ts";
import { createTranscribeHandler } from "./handler.ts";

const providersFor = createProviderResolver(createServiceClient());

Deno.serve(createTranscribeHandler({
  transcriber: async (userId) => fallbackTranscriber(await providersFor(userId)),
  async authenticate(jwt) {
    const db = createUserClient(jwt);
    const { data, error } = await db.auth.getUser(jwt);
    if (error || !data.user) return null;
    return { userId: data.user.id, store: createSupabaseStore(db) };
  },
}));
