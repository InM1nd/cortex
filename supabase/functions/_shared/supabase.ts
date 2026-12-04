import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";

import {
  MAX_JSON_BYTES,
  PAYLOAD_TOO_LARGE,
  readJsonLimited,
  redactSecrets,
  timingSafeEqual,
} from "./security.ts";

export type { SupabaseClient };
export { PAYLOAD_TOO_LARGE };

export function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}

export function optionalEnv(name: string): string | undefined {
  return Deno.env.get(name) || undefined;
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

/** Service-role client: bypasses RLS, so every query must scope by owner_id itself. */
export function createServiceClient(): SupabaseClient {
  return createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), clientOptions);
}

/** Client acting as the caller: PostgREST applies RLS with the forwarded JWT. */
export function createUserClient(jwt: string): SupabaseClient {
  return createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_ANON_KEY"), {
    ...clientOptions,
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
}

export function bearerToken(req: Request): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.get("Authorization") ?? "");
  return match?.[1]?.trim() || null;
}

export const WEBHOOK_SECRET_HEADER = "x-cortex-webhook-secret";

/** Constant-time check of the shared secret sent by DB triggers and pg_cron. */
export function verifyWebhookSecret(req: Request, expected: string | undefined): boolean {
  if (!expected) return false;
  return timingSafeEqual(req.headers.get(WEBHOOK_SECRET_HEADER) ?? "", expected);
}

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/** Size-capped JSON body: invalid JSON yields undefined, an oversized body PAYLOAD_TOO_LARGE. */
export function readJson(req: Request, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  return readJsonLimited(req, maxBytes);
}

export function payloadTooLarge(headers: Record<string, string> = {}): Response {
  return json({ error: `payload too large (max ${MAX_JSON_BYTES} bytes)` }, 413, headers);
}

/** Error text safe to store on rows users can read and to log: secrets redacted, length capped. */
export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSecrets(message).slice(0, 2000);
}

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

/** Keeps work alive after the response on Supabase Edge Runtime; plain Deno just lets it run. */
export function runInBackground(task: Promise<unknown>): void {
  const guarded = task.catch((error) => console.error("background task failed:", errorMessage(error)));
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime) EdgeRuntime.waitUntil(guarded);
}

/** Base URL for function-to-function calls; defaults to the gateway route. */
export function functionsBaseUrl(): string {
  return (optionalEnv("CORTEX_FUNCTIONS_BASE_URL") ?? `${requireEnv("SUPABASE_URL")}/functions/v1`).replace(
    /\/+$/,
    "",
  );
}

export async function invokeFunction(name: string, body: unknown): Promise<void> {
  const response = await fetch(`${functionsBaseUrl()}/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [WEBHOOK_SECRET_HEADER]: requireEnv("CORTEX_WEBHOOK_SECRET"),
    },
    body: JSON.stringify(body),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`${name} responded ${response.status}`);
}
