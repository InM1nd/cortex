// Client side of the `provider-keys` Edge Function: a key goes in, only its status comes back.
import { z } from "zod";
import { TriageProviderSchema, type TriageProvider } from "./schemas.ts";

/** Order of the rows in Settings. */
export const KEY_PROVIDERS = ["gemini", "anthropic", "openai"] as const satisfies readonly TriageProvider[];

export const ProviderKeyStatusSchema = z.object({
  source: z.enum(["user", "server", "none"]),
  /** Last characters of the user's key. */
  hint: z.string().nullable(),
  updated_at: z.string().nullable(),
});
export type ProviderKeyStatus = z.infer<typeof ProviderKeyStatusSchema>;

export const ProviderKeysSchema = z.record(TriageProviderSchema, ProviderKeyStatusSchema);
export type ProviderKeys = z.infer<typeof ProviderKeysSchema>;

export function providerKeyLabel({ source, hint }: ProviderKeyStatus): string {
  if (source === "user") return hint ? `Custom key (…${hint})` : "Custom key";
  return source === "server" ? "Server env" : "Not set";
}

/** The part of a supabase-js client used here. */
export interface FunctionsInvoker {
  functions: {
    invoke(
      name: string,
      options: { method: "GET" | "PUT" | "DELETE"; body?: Record<string, string>; timeout: number },
    ): Promise<{ data: unknown; error: unknown }>;
  };
}

async function call(client: FunctionsInvoker, method: "GET" | "PUT" | "DELETE", body?: Record<string, string>): Promise<ProviderKeys> {
  const { data, error } = await client.functions.invoke("provider-keys", { method, timeout: 20_000, ...(body ? { body } : {}) });
  if (error) throw new Error(await describeError(error));
  return ProviderKeysSchema.parse(data);
}

async function describeError(error: unknown): Promise<string> {
  const response = (error as { context?: unknown }).context;
  if (!(response instanceof Response)) return "Couldn't reach the server";
  if (response.status === 401) return "Your session has expired. Sign out and sign in again.";
  if (response.status === 404) return "This server does not support custom API keys yet";
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : `The server answered with status ${response.status}`;
}

export const fetchProviderKeys = (client: FunctionsInvoker) => call(client, "GET");
export const saveProviderKey = (client: FunctionsInvoker, provider: TriageProvider, apiKey: string) =>
  call(client, "PUT", { provider, api_key: apiKey.trim() });
/** Back to the server's key, if it has one. */
export const clearProviderKey = (client: FunctionsInvoker, provider: TriageProvider) => call(client, "DELETE", { provider });
