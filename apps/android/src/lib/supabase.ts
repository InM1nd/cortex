import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { secureStore } from "./secureStore";
import type { Database } from "@cortex/core";
import type { ConnectionConfig } from "./config";
import { createChunkedStorage } from "./secureStorage";
import { demo } from "../dev/demo";

export type CortexClient = SupabaseClient<Database>;

const storage = createChunkedStorage(secureStore);

/** Session key derives from the URL, so switching servers never mixes sessions. */
export function createCortexClient(config: ConnectionConfig): CortexClient {
  if (demo) return demo.createClient();
  return createClient<Database>(config.url, config.anonKey, {
    auth: { storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
}

/** `_shared` project + `settings` row; the auth trigger already does this, the RPC covers older users. */
export async function ensureUserDefaults(client: CortexClient): Promise<void> {
  const { error } = await client.rpc("ensure_user_defaults");
  if (error) console.warn("ensure_user_defaults failed:", error.message);
}
