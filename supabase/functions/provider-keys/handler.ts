import { z } from "npm:zod@4.6.7";
import { loadProviderKeys, sealProviderKey } from "../_shared/providerKeys.ts";
import type { Env, ProviderKey, ProviderKeyStore } from "../_shared/providerKeys.ts";
import { TriageProviderSchema } from "../_shared/schemas.ts";
import type { TriageProvider } from "../_shared/schemas.ts";
import {
  bearerToken,
  CORS_HEADERS,
  errorMessage,
  json,
  PAYLOAD_TOO_LARGE,
  payloadTooLarge,
  readJson,
} from "../_shared/supabase.ts";

export const MIN_API_KEY_CHARS = 20;
export const MAX_API_KEY_CHARS = 512;

/** Catches a key pasted into the wrong field before it is sent to another company. */
const KEY_FORMAT: Record<TriageProvider, RegExp> = {
  gemini: /^(?!sk-)/,
  anthropic: /^sk-ant-/,
  openai: /^sk-(?!ant-)/,
};

const ProviderSchema = z.object({ provider: TriageProviderSchema });
const SaveSchema = ProviderSchema.extend({
  api_key: z.string().trim().min(MIN_API_KEY_CHARS).max(MAX_API_KEY_CHARS).regex(/^[\x21-\x7e]+$/),
}).refine(({ provider, api_key }) => KEY_FORMAT[provider].test(api_key));

export interface ProviderKeysDeps {
  /** The user id behind a JWT, or null. */
  authenticate(jwt: string): Promise<string | null>;
  store: ProviderKeyStore;
  env: Env;
}

export interface ProviderKeyStatus {
  source: "user" | "server" | "none";
  hint: string | null;
  updated_at: string | null;
}

/** Built field by field, so the key itself can never end up in a response. */
function statusOf(key: ProviderKey | null): ProviderKeyStatus {
  if (key?.source === "user") return { source: "user", hint: key.hint, updated_at: key.updated_at };
  return { source: key ? "server" : "none", hint: null, updated_at: null };
}

const HEADERS = {
  ...CORS_HEADERS,
  "Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS",
  "Cache-Control": "no-store",
};

/** GET status, PUT/POST { provider, api_key }, DELETE { provider }. Every success answers with the new status. */
export function createProviderKeysHandler(deps: ProviderKeysDeps): (req: Request) => Promise<Response> {
  const reply = (body: unknown, status = 200) => json(body, status, HEADERS);

  return async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
    if (!["GET", "PUT", "POST", "DELETE"].includes(req.method)) {
      return reply({ error: "method not allowed" }, 405);
    }

    const jwt = bearerToken(req);
    const userId = jwt ? await deps.authenticate(jwt) : null;
    if (!userId) return reply({ error: "unauthorized" }, 401);

    try {
      if (req.method !== "GET") {
        const raw = await readJson(req);
        if (raw === PAYLOAD_TOO_LARGE) return payloadTooLarge(HEADERS);
        if (req.method === "DELETE") {
          const body = ProviderSchema.safeParse(raw);
          if (!body.success) return reply({ error: "expected { provider }" }, 400);
          await deps.store.remove(userId, body.data.provider);
        } else {
          const body = SaveSchema.safeParse(raw);
          if (!body.success) {
            const provider = ProviderSchema.safeParse(raw);
            const error = provider.success
              ? `this does not look like a valid ${provider.data.provider} API key`
              : "expected { provider, api_key }";
            return reply({ error }, 400);
          }
          const { provider, api_key } = body.data;
          await deps.store.save(userId, provider, await sealProviderKey(userId, provider, api_key, deps.env));
        }
      }
      const keys = await loadProviderKeys(userId, deps.env, deps.store);
      return reply({
        gemini: statusOf(keys.gemini),
        anthropic: statusOf(keys.anthropic),
        openai: statusOf(keys.openai),
      });
    } catch (error) {
      console.error("provider-keys failed:", errorMessage(error));
      return reply({ error: "provider keys are unavailable" }, 500);
    }
  };
}
