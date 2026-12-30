import { createProviderKeyStore } from "../_shared/providerKeys.ts";
import { createServiceClient, optionalEnv } from "../_shared/supabase.ts";
import { createProviderKeysHandler } from "./handler.ts";

const db = createServiceClient();

Deno.serve(createProviderKeysHandler({
  store: createProviderKeyStore(db),
  env: optionalEnv,
  async authenticate(jwt) {
    const { data, error } = await db.auth.getUser(jwt);
    return error || !data.user ? null : data.user.id;
  },
}));
