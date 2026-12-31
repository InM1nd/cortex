/**
 * Users' own provider API keys (0013_provider_api_keys.sql). AES-256-GCM through WebCrypto; owner and provider
 * are authenticated with the ciphertext, so a row copied to another user or provider does not decrypt.
 */
import { z } from "npm:zod@4.6.7";
import { bytesToBase64 } from "./budget.ts";
import { TriageProviderSchema } from "./schemas.ts";
import type { TriageProvider } from "./schemas.ts";
import { errorMessage, optionalEnv } from "./supabase.ts";
import type { SupabaseClient } from "./supabase.ts";

export type Env = (name: string) => string | undefined;

const PROVIDER_ENV: Record<TriageProvider, string> = {
  gemini: "GEMINI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

const MIN_ENCRYPTION_KEY_CHARS = 32;
const HINT_CHARS = 4;

const StoredProviderKeySchema = z.object({
  provider: TriageProviderSchema,
  ciphertext: z.string(),
  nonce: z.string(),
  hint: z.string(),
  updated_at: z.string(),
});
export type StoredProviderKey = z.infer<typeof StoredProviderKeySchema>;
export type SealedProviderKey = Pick<StoredProviderKey, "ciphertext" | "nonce" | "hint">;

export interface ProviderKeyStore {
  load(ownerId: string): Promise<StoredProviderKey[]>;
  save(ownerId: string, provider: TriageProvider, sealed: SealedProviderKey): Promise<void>;
  remove(ownerId: string, provider: TriageProvider): Promise<void>;
}

export type ProviderKey =
  | { source: "user"; key: string; hint: string; updated_at: string }
  | { source: "server"; key: string };
export type ProviderKeys = Record<TriageProvider, ProviderKey | null>;

const encode = (text: string) => new TextEncoder().encode(text);
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/**
 * Secrets the encryption key is derived from, the one for new rows first. The service-role key stays in the
 * list so rows saved before PROVIDER_KEYS_ENCRYPTION_KEY was set still open.
 */
function masterSecrets(env: Env): string[] {
  const dedicated = env("PROVIDER_KEYS_ENCRYPTION_KEY");
  if (dedicated && dedicated.length < MIN_ENCRYPTION_KEY_CHARS) {
    throw new Error(`PROVIDER_KEYS_ENCRYPTION_KEY must have at least ${MIN_ENCRYPTION_KEY_CHARS} characters`);
  }
  const secrets = [dedicated, env("SUPABASE_SERVICE_ROLE_KEY")].filter((secret) => !!secret) as string[];
  if (secrets.length === 0) throw new Error("no secret to encrypt provider keys with");
  return secrets;
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encode("cortex/provider_api_keys/v1") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const gcm = (ownerId: string, provider: TriageProvider, iv: Uint8Array<ArrayBuffer>) => ({
  name: "AES-GCM",
  iv,
  additionalData: encode(JSON.stringify([ownerId.toLowerCase(), provider])),
});

export async function sealProviderKey(
  ownerId: string,
  provider: TriageProvider,
  apiKey: string,
  env: Env = optionalEnv,
): Promise<SealedProviderKey> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(masterSecrets(env)[0]!);
  const sealed = await crypto.subtle.encrypt(gcm(ownerId, provider, iv), key, encode(apiKey));
  return {
    ciphertext: bytesToBase64(new Uint8Array(sealed)),
    nonce: bytesToBase64(iv),
    hint: apiKey.slice(-HINT_CHARS),
  };
}

export async function openProviderKey(
  ownerId: string,
  row: Pick<StoredProviderKey, "provider" | "ciphertext" | "nonce">,
  env: Env = optionalEnv,
): Promise<string> {
  const params = gcm(ownerId, row.provider, fromBase64(row.nonce));
  for (const secret of masterSecrets(env)) {
    try {
      const plain = await crypto.subtle.decrypt(params, await deriveKey(secret), fromBase64(row.ciphertext));
      return new TextDecoder().decode(plain);
    } catch {
      // Sealed with the other secret, or damaged.
    }
  }
  throw new Error("it does not decrypt with the current encryption key; save it again in Settings");
}

/** The user's key where one is saved and readable, else the server's. Throws when the table cannot be read. */
export async function loadProviderKeys(
  ownerId: string,
  env: Env,
  store: Pick<ProviderKeyStore, "load">,
): Promise<ProviderKeys> {
  const keys = { gemini: null, anthropic: null, openai: null } as ProviderKeys;
  for (const provider of TriageProviderSchema.options) {
    const key = env(PROVIDER_ENV[provider]);
    if (key) keys[provider] = { source: "server", key };
  }
  for (const row of await store.load(ownerId)) {
    try {
      const key = await openProviderKey(ownerId, row, env);
      keys[row.provider] = { source: "user", key, hint: row.hint, updated_at: row.updated_at };
    } catch (error) {
      console.warn(`saved ${row.provider} key ignored:`, errorMessage(error));
    }
  }
  return keys;
}

/** For the functions that call providers: never fails, a broken key table means the server's keys. */
export async function resolveProviderKeys(
  ownerId: string,
  env: Env,
  store: Pick<ProviderKeyStore, "load">,
): Promise<ProviderKeys> {
  try {
    return await loadProviderKeys(ownerId, env, store);
  } catch (error) {
    console.warn("user provider keys unavailable, using the server's:", errorMessage(error));
    return await loadProviderKeys(ownerId, env, { load: () => Promise.resolve([]) });
  }
}

/** Needs the service-role client: nobody else can read the table. Every query filters by owner. */
export function createProviderKeyStore(db: SupabaseClient): ProviderKeyStore {
  const check = (error: { message: string } | null, what: string) => {
    if (error) throw new Error(`${what}: ${error.message}`);
  };
  return {
    async load(ownerId) {
      const { data, error } = await db.from("provider_api_keys")
        .select("provider, ciphertext, nonce, hint, updated_at").eq("owner_id", ownerId);
      check(error, "load provider keys");
      return z.array(StoredProviderKeySchema).parse(data);
    },
    async save(ownerId, provider, sealed) {
      const { error } = await db.from("provider_api_keys").upsert(
        { owner_id: ownerId, provider, ...sealed },
        { onConflict: "owner_id,provider" },
      );
      check(error, "save provider key");
    },
    async remove(ownerId, provider) {
      const { error } = await db.from("provider_api_keys").delete().eq("owner_id", ownerId)
        .eq("provider", provider);
      check(error, "delete provider key");
    },
  };
}
