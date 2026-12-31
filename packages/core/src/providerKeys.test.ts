import { describe, expect, it } from "vitest";
import { clearProviderKey, fetchProviderKeys, providerKeyLabel, saveProviderKey, type FunctionsInvoker, type ProviderKeys } from "./providerKeys.ts";

const none = { source: "none", hint: null, updated_at: null } as const;
const status: ProviderKeys = { gemini: { ...none, source: "server" }, anthropic: none, openai: { source: "user", hint: "ab12", updated_at: "2026-12-30T10:00:00Z" } };

function fakeClient(result: { data: unknown; error: unknown }) {
  const calls: unknown[] = [];
  const client: FunctionsInvoker = {
    functions: {
      invoke: async (name, { method, body }) => {
        calls.push([name, method, body]);
        return result;
      },
    },
  };
  return { client, calls };
}

describe("provider keys client", () => {
  it("reads, saves and clears through the function, with the key in the body only", async () => {
    const { client, calls } = fakeClient({ data: status, error: null });
    expect(await fetchProviderKeys(client)).toEqual(status);
    await saveProviderKey(client, "openai", " sk-test ");
    await clearProviderKey(client, "openai");
    expect(calls).toEqual([
      ["provider-keys", "GET", undefined],
      ["provider-keys", "PUT", { provider: "openai", api_key: "sk-test" }],
      ["provider-keys", "DELETE", { provider: "openai" }],
    ]);
  });

  it("explains failures", async () => {
    const failing = (httpStatus: number, body: unknown = {}) =>
      fetchProviderKeys(fakeClient({ data: null, error: { message: "non-2xx", context: new Response(JSON.stringify(body), { status: httpStatus }) } }).client);
    await expect(failing(400, { error: "this does not look like a valid openai API key" })).rejects.toThrow("valid openai API key");
    await expect(failing(401)).rejects.toThrow("session has expired");
    await expect(failing(404)).rejects.toThrow("does not support");
    await expect(failing(502)).rejects.toThrow("status 502");
    await expect(fetchProviderKeys(fakeClient({ data: null, error: new Error("fetch failed") }).client)).rejects.toThrow("Couldn't reach");
  });

  it("labels every source", () => {
    expect([status.openai, status.gemini, status.anthropic].map(providerKeyLabel)).toEqual(["Custom key (…ab12)", "Server env", "Not set"]);
  });
});
