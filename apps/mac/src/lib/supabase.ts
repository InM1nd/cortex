import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@cortex/core";
import { createMockClient } from "../dev/mockClient.ts";
import type { ConnectionConfig } from "./config.ts";

export type CortexClient = SupabaseClient<Database>;

/**
 * Both windows share the webview origin, so the session in `localStorage` is shared too: the
 * capture spotlight sees the sign-in done in the main window. The storage key derives from the
 * URL, so switching servers never mixes sessions.
 */
export function createCortexClient(config: ConnectionConfig): CortexClient {
  // Same check as config.ts MOCK_MODE, inlined so Vite folds it to `false` and drops src/dev/ from builds.
  if (import.meta.env.DEV && import.meta.env.VITE_MOCK === "1") return createMockClient();
  return createClient<Database>(config.url, config.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
}

/** `_shared` project + `settings` row; the auth trigger already does this, the RPC covers older users. */
export async function ensureUserDefaults(client: CortexClient): Promise<void> {
  const { error } = await client.rpc("ensure_user_defaults");
  if (error) console.warn("ensure_user_defaults failed:", error.message);
}
