import { assert, assertEquals, assertFalse, assertNotEquals, assertRejects } from "@std/assert";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { createProviderResolver } from "./llm/providers.ts";
import {
  createProviderKeyStore,
  loadProviderKeys,
  openProviderKey,
  resolveProviderKeys,
  sealProviderKey,
} from "./providerKeys.ts";
import type { Env, StoredProviderKey } from "./providerKeys.ts";
import type { TriageProvider } from "./schemas.ts";
import { OWNER } from "./test_helpers.ts";

const OTHER = "b0000000-0000-4000-8000-00000000000b";
const USER_KEY = `sk-${"u".repeat(40)}ab12`;
const UPDATED = "2026-12-30T10:00:00Z";

const envOf = (vars: Record<string, string>): Env => (name) => vars[name];
const env = envOf({
  SUPABASE_SERVICE_ROLE_KEY: "service-role",
  OPENAI_API_KEY: "server-openai",
  GEMINI_API_KEY: "server-gemini",
});

async function row(
  provider: TriageProvider,
  key = USER_KEY,
  sealEnv = env,
  owner = OWNER,
): Promise<StoredProviderKey> {
  return { provider, updated_at: UPDATED, ...await sealProviderKey(owner, provider, key, sealEnv) };
}
const storeOf = (...rows: StoredProviderKey[]) => ({ load: () => Promise.resolve(rows) });

/** Runs `fn` with console.warn captured. */
async function warnings(fn: () => Promise<void>): Promise<string> {
  const original = console.warn;
  const lines: string[] = [];
  console.warn = (...args) => lines.push(args.join(" "));
  try {
    await fn();
  } finally {
    console.warn = original;
  }
  return lines.join("\n");
}

Deno.test("provider keys: seal and open round-trip, with a fresh nonce and only a hint in clear", async () => {
  const [a, b] = [await row("openai"), await row("openai")];
  assertEquals(await openProviderKey(OWNER, a, env), USER_KEY);
  assertEquals(a.hint, "ab12");
  assertNotEquals(a.nonce, b.nonce);
  assertNotEquals(a.ciphertext, b.ciphertext);
  assertFalse(JSON.stringify(a).includes(USER_KEY));
  assertFalse(atob(a.ciphertext).includes("uuuu"));
});

Deno.test("provider keys: another owner, provider, secret or a changed byte does not open", async () => {
  const sealed = await row("openai");
  const flipped = (sealed.ciphertext[0] === "A" ? "B" : "A") + sealed.ciphertext.slice(1);
  await assertRejects(() => openProviderKey(OTHER, sealed, env));
  await assertRejects(() => openProviderKey(OWNER, { ...sealed, provider: "gemini" }, env));
  await assertRejects(() => openProviderKey(OWNER, sealed, envOf({ SUPABASE_SERVICE_ROLE_KEY: "rotated" })));
  await assertRejects(() => openProviderKey(OWNER, { ...sealed, ciphertext: flipped }, env));
});

Deno.test("provider keys: a dedicated encryption key is used once set, older rows still open", async () => {
  const dedicated = envOf({
    SUPABASE_SERVICE_ROLE_KEY: "service-role",
    PROVIDER_KEYS_ENCRYPTION_KEY: "d".repeat(64),
  });
  assertEquals(await openProviderKey(OWNER, await row("openai"), dedicated), USER_KEY);
  const sealed = await row("openai", USER_KEY, dedicated);
  assertEquals(await openProviderKey(OWNER, sealed, dedicated), USER_KEY);
  await assertRejects(() => openProviderKey(OWNER, sealed, env));
  await assertRejects(
    () => sealProviderKey(OWNER, "openai", USER_KEY, envOf({ PROVIDER_KEYS_ENCRYPTION_KEY: "short" })),
    Error,
    "at least 32",
  );
  await assertRejects(() => sealProviderKey(OWNER, "openai", USER_KEY, envOf({})), Error, "no secret");
});

Deno.test("resolveProviderKeys: the user's key wins, then the server's, then none", async () => {
  assertEquals(await resolveProviderKeys(OWNER, env, storeOf(await row("openai"))), {
    openai: { source: "user", key: USER_KEY, hint: "ab12", updated_at: UPDATED },
    gemini: { source: "server", key: "server-gemini" },
    anthropic: null,
  });
  const keys = await resolveProviderKeys(OWNER, env, storeOf());
  assertEquals(keys.openai, { source: "server", key: "server-openai" });
});

Deno.test("resolveProviderKeys: an unreadable row or table falls back to the server without leaking", async () => {
  const stolen = await row("openai", USER_KEY, env, OTHER);
  const log = await warnings(async () => {
    const keys = await resolveProviderKeys(OWNER, env, storeOf(stolen));
    assertEquals(keys.openai?.source, "server");
    const broken = { load: () => Promise.reject(new Error("relation does not exist")) };
    assertEquals((await resolveProviderKeys(OWNER, env, broken)).gemini?.source, "server");
    await assertRejects(() => loadProviderKeys(OWNER, env, broken));
  });
  assert(log.includes("openai"));
  assertFalse(log.includes(USER_KEY) || log.includes(stolen.ciphertext));
});

Deno.test("provider resolver: calls OpenAI with the user's key, and never through OPENAI_BASE_URL", async () => {
  const vars = {
    SUPABASE_SERVICE_ROLE_KEY: "service-role",
    OPENAI_API_KEY: "server-openai",
    OPENAI_BASE_URL: "http://gateway.test/v1",
  };
  const originalFetch = globalThis.fetch;
  const before = Object.keys(vars).map((name) => [name, Deno.env.get(name)] as const);
  for (const [name, value] of Object.entries(vars)) Deno.env.set(name, value);
  const calls: string[] = [];
  const queries: URL[] = [];
  let rows = [await row("openai")];
  globalThis.fetch = (input, init) => {
    const req = new Request(input as RequestInfo, init);
    // The SDK also probes FormData support with a data: URL.
    if (!req.url.startsWith("data:")) {
      calls.push(`${new URL(req.url).host} ${req.headers.get("authorization")}`);
    }
    return Promise.resolve(Response.json({ text: "hi" }));
  };
  try {
    const db = createClient("http://db.test", "service-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input) => {
          queries.push(new URL(input as string));
          return Promise.resolve(Response.json(rows));
        },
      },
    });
    const resolve = createProviderResolver(db);
    const transcribe = async () => {
      const { openai } = await resolve(OWNER);
      await openai!.transcribeAudio({
        audio: new Uint8Array([1]),
        mimeType: "audio/mp4",
        model: "gpt-transcribe",
        vocabulary: [],
        multiSpeaker: false,
      });
    };
    await transcribe();
    rows = [];
    await transcribe();
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of before) {
      value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
    }
  }
  assertEquals(calls, [`api.openai.com Bearer ${USER_KEY}`, "gateway.test Bearer server-openai"]);
  assertEquals(queries[0]!.searchParams.get("owner_id"), `eq.${OWNER}`);
});

Deno.test("provider key store: writes and deletes are scoped to owner and provider", async () => {
  const requests: Request[] = [];
  const db = createClient("http://db.test", "service-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        requests.push(new Request(input as RequestInfo, init));
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    },
  });
  const store = createProviderKeyStore(db);
  await store.save(OWNER, "gemini", { ciphertext: "c", nonce: "n", hint: "ab12" });
  await store.remove(OWNER, "gemini");
  const [save, remove] = requests;
  assertEquals(new URL(save!.url).searchParams.get("on_conflict"), "owner_id,provider");
  assertEquals(await save!.json(), {
    owner_id: OWNER,
    provider: "gemini",
    ciphertext: "c",
    nonce: "n",
    hint: "ab12",
  });
  assertEquals(remove!.method, "DELETE");
  assertEquals(new URL(remove!.url).search, `?owner_id=eq.${OWNER}&provider=eq.gemini`);
});
