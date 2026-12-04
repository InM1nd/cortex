import { geminiFromEnv } from "../_shared/llm/providers.ts";
import { createUserNoteReader } from "../_shared/store.ts";
import { createUserClient } from "../_shared/supabase.ts";
import { createSearchHandler } from "./handler.ts";

Deno.serve(createSearchHandler({
  embedder: geminiFromEnv(),
  async authenticate(jwt) {
    const db = createUserClient(jwt);
    const { data, error } = await db.auth.getUser(jwt);
    if (error || !data.user) return null;
    return { userId: data.user.id, notes: createUserNoteReader(db) };
  },
}));
