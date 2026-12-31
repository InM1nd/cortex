import { createProviderResolver } from "../_shared/llm/providers.ts";
import { DEFAULT_SETTINGS } from "../_shared/schemas.ts";
import { createUserNoteReader } from "../_shared/store.ts";
import { createServiceClient, createUserClient } from "../_shared/supabase.ts";
import { createSearchHandler } from "./handler.ts";

const providersFor = createProviderResolver(createServiceClient());

Deno.serve(createSearchHandler({
  embedder: async (userId) => (await providersFor(userId)).gemini,
  async authenticate(jwt) {
    const db = createUserClient(jwt);
    const { data, error } = await db.auth.getUser(jwt);
    if (error || !data.user) return null;
    return {
      userId: data.user.id,
      notes: createUserNoteReader(db),
      async embedModel() {
        const settings = await db.from("settings").select("embed_model").maybeSingle();
        if (settings.error) throw new Error(`load settings: ${settings.error.message}`);
        return settings.data?.embed_model ?? DEFAULT_SETTINGS.embed_model;
      },
    };
  },
}));
