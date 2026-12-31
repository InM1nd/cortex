import { assert, assertEquals, assertFalse } from "@std/assert";
import { openProviderKey } from "../_shared/providerKeys.ts";
import type { Env, ProviderKeyStore, StoredProviderKey } from "../_shared/providerKeys.ts";
import { OWNER } from "../_shared/test_helpers.ts";
import { createProviderKeysHandler, MAX_API_KEY_CHARS } from "./handler.ts";

const OTHER = "b0000000-0000-4000-8000-00000000000b";
const UPDATED = "2026-12-30T10:00:00Z";
const OPENAI = `sk-proj-${"o".repeat(30)}ab12`;
const ANTHROPIC = `sk-ant-${"a".repeat(30)}cd34`;
const GEMINI = `AIza${"g".repeat(31)}ef56`;
const NONE = { source: "none", hint: null, updated_at: null };
const SERVER = { source: "server", hint: null, updated_at: null };

const env: Env = (name) =>
  ({ SUPABASE_SERVICE_ROLE_KEY: "service-role", OPENAI_API_KEY: "server-openai-key" })[name];

function setup(overrides: Partial<ProviderKeyStore> = {}) {
  const tables = new Map<string, StoredProviderKey[]>();
  const rowsOf = (owner: string) => tables.get(owner) ?? [];
  const store: ProviderKeyStore = {
    load: (owner) => Promise.resolve(rowsOf(owner)),
    save(owner, provider, sealed) {
      const rest = rowsOf(owner).filter((row) => row.provider !== provider);
      tables.set(owner, [...rest, { provider, updated_at: UPDATED, ...sealed }]);
      return Promise.resolve();
    },
    remove(owner, provider) {
      tables.set(owner, rowsOf(owner).filter((row) => row.provider !== provider));
      return Promise.resolve();
    },
    ...overrides,
  };
  const users: Record<string, string> = { alice: OWNER, bob: OTHER };
  const handler = createProviderKeysHandler({
    store,
    env,
    authenticate: (jwt) => Promise.resolve(users[jwt] ?? null),
  });
  const call = async (method: string, body?: unknown, jwt: string | null = "alice") => {
    const response = await handler(
      new Request("http://localhost/provider-keys", {
        method,
        headers: jwt ? { Authorization: `Bearer ${jwt}` } : {},
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, body: text ? JSON.parse(text) : null };
  };
  return { call, rowsOf };
}

Deno.test("provider-keys: every method needs a user JWT; CORS allows the methods used", async () => {
  const { call, rowsOf } = setup();
  for (const method of ["GET", "PUT", "POST", "DELETE"]) {
    const body = method === "GET" ? undefined : { provider: "openai", api_key: OPENAI };
    assertEquals((await call(method, body, null)).status, 401);
    assertEquals((await call(method, body, "anon-key")).status, 401);
  }
  assertEquals(rowsOf(OWNER), []);
  assertEquals((await call("PATCH", {})).status, 405);
  const preflight = await call("OPTIONS", undefined, null);
  assertEquals(preflight.status, 204);
  for (const method of ["GET", "PUT", "DELETE"]) {
    assert(preflight.headers.get("Access-Control-Allow-Methods")?.includes(method));
  }
});

Deno.test("provider-keys: GET, PUT and DELETE report the source and never the key", async () => {
  const { call, rowsOf } = setup();
  const first = await call("GET");
  assertEquals(first.body, { gemini: NONE, anthropic: NONE, openai: SERVER });
  assertEquals(first.headers.get("Cache-Control"), "no-store");

  const replies = [
    first,
    await call("PUT", { provider: "openai", api_key: ` ${OPENAI}\n` }),
    await call("POST", { provider: "anthropic", api_key: ANTHROPIC }),
    await call("PUT", { provider: "gemini", api_key: GEMINI }),
    await call("GET"),
  ];
  assertEquals(replies.at(-1)!.body, {
    gemini: { source: "user", hint: "ef56", updated_at: UPDATED },
    anthropic: { source: "user", hint: "cd34", updated_at: UPDATED },
    openai: { source: "user", hint: "ab12", updated_at: UPDATED },
  });
  const openai = rowsOf(OWNER).find((row) => row.provider === "openai")!;
  assertEquals(await openProviderKey(OWNER, openai, env), OPENAI, "stored trimmed and encrypted");

  replies.push(await call("DELETE", { provider: "openai" }), await call("DELETE", { provider: "gemini" }));
  assertEquals(replies.at(-1)!.body.openai, SERVER, "back to the server's key");
  assertEquals(replies.at(-1)!.body.gemini, NONE);
  assertEquals(replies.at(-1)!.body.anthropic.source, "user");

  const stored = [openai.ciphertext, openai.nonce, ...rowsOf(OWNER).map((row) => row.ciphertext)];
  for (const { status, text } of replies) {
    assertEquals(status, 200);
    for (const secret of [OPENAI, ANTHROPIC, GEMINI, "server-openai-key", ...stored]) {
      assertFalse(text.includes(secret));
    }
  }
});

Deno.test("provider-keys: users only see and change their own keys", async () => {
  const { call } = setup();
  await call("PUT", { provider: "openai", api_key: OPENAI });
  assertEquals((await call("GET", undefined, "bob")).body.openai, SERVER);
  await call("DELETE", { provider: "openai", owner_id: OWNER }, "bob");
  assertEquals((await call("GET")).body.openai.source, "user");
});

Deno.test("provider-keys: rejects malformed keys without echoing them", async () => {
  const { call, rowsOf } = setup();
  const bad: unknown[] = [
    { provider: "mistral", api_key: OPENAI },
    { provider: "openai" },
    { provider: "openai", api_key: "   " },
    { provider: "openai", api_key: "sk-short" },
    { provider: "openai", api_key: `sk-${"x".repeat(MAX_API_KEY_CHARS)}` },
    { provider: "openai", api_key: `sk-${"x".repeat(20)}\r\nX-Injected: 1` },
    { provider: "openai", api_key: `sk-${"ключ".repeat(10)}` },
    { provider: "openai", api_key: ANTHROPIC },
    { provider: "anthropic", api_key: OPENAI },
    { provider: "gemini", api_key: OPENAI },
    [],
  ];
  for (const body of bad) {
    const reply = await call("PUT", body);
    assertEquals(reply.status, 400, JSON.stringify(body));
    const key = (body as { api_key?: string }).api_key?.trim();
    if (key) assertFalse(reply.text.includes(key));
  }
  assertEquals((await call("DELETE", { provider: "mistral" })).status, 400);
  assertEquals((await call("PUT", { provider: "openai", api_key: "x".repeat(70_000) })).status, 413);
  assertEquals(rowsOf(OWNER), []);
});

Deno.test("provider-keys: a storage failure is a generic 500 and the key stays out of the log", async () => {
  const { call } = setup({ save: () => Promise.reject(new Error(`insert failed for ${OPENAI}`)) });
  const original = console.error;
  const lines: string[] = [];
  console.error = (...args) => lines.push(args.join(" "));
  try {
    const reply = await call("PUT", { provider: "openai", api_key: OPENAI });
    assertEquals(reply.status, 500);
    assertEquals(reply.body, { error: "provider keys are unavailable" });
  } finally {
    console.error = original;
  }
  assert(lines.join().includes("insert failed"));
  assertFalse(lines.join().includes(OPENAI));
});
