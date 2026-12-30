import { assert, assertEquals } from "@std/assert";
import type { Embedder } from "../_shared/llm/types.ts";
import type { NoteContent } from "../_shared/schemas.ts";
import type { NoteReader, SearchParams } from "../_shared/store.ts";
import { OWNER, searchRow, vector } from "../_shared/test_helpers.ts";
import { createSearchHandler, renderNote } from "./handler.ts";

function noteContent(id: string, body: string): NoteContent {
  return {
    id,
    owner_id: OWNER,
    project_key: "cortex",
    slug: id,
    type: "solution",
    title: `Title ${id.slice(-1)}`,
    summary: "Summary",
    body_md: body,
    tags: [],
    stale: false,
    token_estimate: Math.ceil(body.length / 4),
    version: 1,
    content_hash: null,
  };
}

const ids = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
];
const notes = new Map([
  [ids[0]!, noteContent(ids[0]!, "a".repeat(300))],
  [ids[1]!, noteContent(ids[1]!, "b".repeat(5000))],
  [ids[2]!, noteContent(ids[2]!, "c".repeat(200))],
]);

function reader(calls: SearchParams[]): NoteReader {
  return {
    searchNotes(_owner, params) {
      calls.push(params);
      return Promise.resolve(ids.map((id) => searchRow({ id })));
    },
    getNotes(_owner, wanted) {
      return Promise.resolve(wanted.flatMap((id) => notes.get(id) ?? []));
    },
  };
}

function request(body: unknown, token: string | null = "jwt"): Request {
  return new Request("http://localhost/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

function handler(
  calls: SearchParams[],
  embedder: Embedder | null,
  embedModel: () => Promise<string> = () => Promise.resolve("model-a"),
) {
  return createSearchHandler({
    embedder(userId) {
      assertEquals(userId, OWNER);
      return Promise.resolve(embedder);
    },
    authenticate: (jwt) =>
      Promise.resolve(jwt === "jwt" ? { userId: OWNER, notes: reader(calls), embedModel } : null),
  });
}

Deno.test("search: rejects missing or invalid JWTs", async () => {
  assertEquals((await handler([], null)(request({ query: "x" }, null))).status, 401);
  assertEquals((await handler([], null)(request({ query: "x" }, "forged"))).status, 401);
});

Deno.test("search: validates input and answers CORS preflight", async () => {
  assertEquals((await handler([], null)(request({ query: "x", limit: 1000 }))).status, 400);
  const preflight = await handler([], null)(new Request("http://localhost/search", { method: "OPTIONS" }));
  assertEquals(preflight.status, 204);
  assertEquals(preflight.headers.get("Access-Control-Allow-Origin"), "*");
});

Deno.test("search: hybrid query with embedding returns compact lines", async () => {
  const calls: SearchParams[] = [];
  const embedder: Embedder = { embedText: () => Promise.resolve(vector()) };
  const response = await handler(calls, embedder)(
    request({ query: "pg cron", project_key: "github.com/me/cortex", limit: 5 }),
  );
  assertEquals(response.status, 200);
  const body = await response.json();
  assertEquals(body.mode, "search");
  assertEquals(body.embedding_used, true);
  assertEquals(body.results.length, 3);
  assert(String(body.results[0].line).startsWith(`${ids[0]} · solution · cortex · pg_cron basics`));
  assertEquals(calls[0]!.projectKey, "github.com/me/cortex");
  assertEquals(calls[0]!.limit, 5);
  assertEquals(calls[0]!.embedding?.length, 768);
});

Deno.test("search: falls back to full text + trigram when embedding fails or no key", async () => {
  for (const embedder of [null, { embedText: () => Promise.reject(new Error("no quota")) }]) {
    const calls: SearchParams[] = [];
    const body = await (await handler(calls, embedder)(request({ query: "pg cron" }))).json();
    assertEquals(body.embedding_used, false);
    assertEquals(calls[0]!.embedding, null);
  }
});

Deno.test("search: embeds with the caller's model and caches by model and normalized query", async () => {
  const embedded: string[] = [];
  let model = "model-a";
  const embedder: Embedder = {
    embedText: (text, options) => {
      embedded.push(`${options?.model}: ${text}`);
      return Promise.resolve(vector(embedded.length));
    },
  };
  const calls: SearchParams[] = [];
  const search = handler(calls, embedder, () => Promise.resolve(model));
  await search(request({ query: "pg  cron" }));
  await search(request({ query: " pg cron\n" }));
  assertEquals(embedded, ["model-a: pg cron"]);
  assertEquals(calls[1]!.embedding, calls[0]!.embedding);
  assertEquals(calls[1]!.query, " pg cron\n");
  model = "model-b";
  await search(request({ query: "pg cron" }));
  assertEquals(embedded, ["model-a: pg cron", "model-b: pg cron"]);
});

Deno.test("search: a failed embedding is not cached, unreadable settings fall back to lexical", async () => {
  let attempts = 0;
  const flaky: Embedder = {
    embedText: () => ++attempts === 1 ? Promise.reject(new Error("503")) : Promise.resolve(vector()),
  };
  const search = handler([], flaky);
  assertEquals((await (await search(request({ query: "x" }))).json()).embedding_used, false);
  assertEquals((await (await search(request({ query: "x" }))).json()).embedding_used, true);
  const noSettings = handler([], flaky, () => Promise.reject(new Error("load settings")));
  assertEquals((await (await noSettings(request({ query: "x" }))).json()).embedding_used, false);
});

Deno.test("get: packs whole notes within max_bytes and reports omissions", async () => {
  const body = await (await handler([], null)(request({ mode: "get", ids, max_bytes: 1000 }))).json();
  assertEquals(body.mode, "get");
  assertEquals(body.notes.map((n: { id: string }) => n.id), [ids[0], ids[2]]);
  assertEquals(body.omitted, [{
    id: ids[1],
    bytes: new TextEncoder().encode(renderNote(notes.get(ids[1]!)!)).length,
    reason: "oversized",
  }]);
  assert(body.total_bytes <= 1000);
  assert(String(body.notes[0].content).endsWith("a".repeat(300)), "notes are never truncated");
});

Deno.test("get: without ids, packs the top search results in rank order", async () => {
  const body = await (await handler([], null)(request({ mode: "get", query: "anything" }))).json();
  assertEquals(body.max_bytes, 10000);
  assertEquals(body.notes.map((n: { id: string }) => n.id), ids);
});
