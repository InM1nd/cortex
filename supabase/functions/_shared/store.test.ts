import { assert, assertEquals } from "@std/assert";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { createSupabaseStore, createUserNoteReader } from "./store.ts";
import { CAPTURE_ID, OWNER, searchRow, vector } from "./test_helpers.ts";

interface Recorded {
  method: string;
  url: URL;
  body: unknown;
}

/** supabase-js against a fake PostgREST, to pin down the requests the store sends. */
function storeWith(respond: (req: Recorded) => unknown) {
  const requests: Recorded[] = [];
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const text = await req.text();
    const recorded = { method: req.method, url: new URL(req.url), body: text ? JSON.parse(text) : undefined };
    requests.push(recorded);
    return Response.json(respond(recorded));
  };
  const db = createClient("http://db.test", "service-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fakeFetch },
  });
  return { db, requests };
}

Deno.test("claimCapture is a conditional update on the allowed statuses", async () => {
  const { db, requests } = storeWith(() => [{ id: CAPTURE_ID }]);
  assert(await createSupabaseStore(db).claimCapture(CAPTURE_ID, ["queued", "failed"], "transcribing"));
  const req = requests[0]!;
  assertEquals(req.method, "PATCH");
  assertEquals(req.url.pathname, "/rest/v1/captures");
  assertEquals(req.url.searchParams.get("id"), `eq.${CAPTURE_ID}`);
  assertEquals(req.url.searchParams.get("status"), "in.(queued,failed)");
  assertEquals(req.body, { status: "transcribing" });
});

Deno.test("claimCapture reports a lost race", async () => {
  const { db } = storeWith(() => []);
  assertEquals(await createSupabaseStore(db).claimCapture(CAPTURE_ID, ["queued"], "triaging"), false);
});

Deno.test("service searches pass p_owner_id and a pgvector literal", async () => {
  const { db, requests } = storeWith(() => [searchRow()]);
  const rows = await createSupabaseStore(db).searchNotes(OWNER, {
    query: "q",
    embedding: vector(0.5),
    limit: 20,
  });
  assertEquals(rows.length, 1);
  const req = requests[0]!;
  assertEquals(req.url.pathname, "/rest/v1/rpc/search_notes");
  const body = req.body as Record<string, unknown>;
  assertEquals(body.p_owner_id, OWNER);
  assertEquals(body.p_statuses, ["active", "proposed"]);
  assert(String(body.p_embedding).startsWith("[0.5,0.5,"));
});

Deno.test("user reader does not add an owner filter (RLS does it)", async () => {
  const { db, requests } = storeWith(() => []);
  await createUserNoteReader(db).getNotes(OWNER, [CAPTURE_ID]);
  assertEquals(requests[0]!.url.searchParams.get("owner_id"), null);
});

Deno.test("getNotes and topTags skip trashed notes", async () => {
  const { db, requests } = storeWith(() => []);
  const store = createSupabaseStore(db);
  await store.getNotes(OWNER, [CAPTURE_ID]);
  await store.topTags(OWNER, 10);
  for (const req of requests) assertEquals(req.url.searchParams.get("deleted_at"), "is.null");
});

Deno.test("topTags ranks tags by frequency over the latest 1000 notes", async () => {
  const { db, requests } = storeWith(() => [{ tags: ["b", "a"] }, { tags: ["c", "a"] }, { tags: ["c"] }]);
  assertEquals(await createSupabaseStore(db).topTags(OWNER, 2), ["a", "c"]);
  assertEquals(requests[0]!.url.searchParams.get("limit"), "1000");
  assertEquals(requests[0]!.url.searchParams.get("owner_id"), `eq.${OWNER}`);
});

Deno.test("settings fall back to defaults when the user has no row", async () => {
  const { db } = storeWith(() => null);
  const settings = await createSupabaseStore(db).getSettings(OWNER);
  assertEquals(settings.triage_model, "claude-opus-5-5");
});

Deno.test("setNoteEmbedding is guarded by content_hash", async () => {
  const { db, requests } = storeWith(() => [{ id: CAPTURE_ID }]);
  assert(await createSupabaseStore(db).setNoteEmbedding(CAPTURE_ID, "abc", vector()));
  assertEquals(requests[0]!.url.searchParams.get("content_hash"), "eq.abc");
});
