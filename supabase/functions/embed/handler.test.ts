import { assertEquals } from "@std/assert";
import type { Embedder } from "../_shared/llm/types.ts";
import type { NoteContent } from "../_shared/schemas.ts";
import { FakeStore, NOTE_ID, OWNER, vector, webhookRequest } from "../_shared/test_helpers.ts";
import { createEmbedHandler, embedNote, noteEmbeddingText } from "./handler.ts";

const note: NoteContent = {
  id: NOTE_ID,
  owner_id: OWNER,
  project_key: null,
  slug: "s",
  type: "rule",
  title: "Pin versions",
  summary: "Reproducible builds",
  body_md: "Body",
  tags: ["deps"],
  stale: false,
  token_estimate: 1,
  version: 1,
  content_hash: "h1",
};

const embedder: Embedder = { embedText: () => Promise.resolve(vector()) };

Deno.test("embeds a note and stores it when content is unchanged", async () => {
  const store = new FakeStore();
  store.notes.set(NOTE_ID, { ...note });
  assertEquals(await embedNote(NOTE_ID, { store, embedder }), { status: "embedded" });
  assertEquals(store.notes.get(NOTE_ID)!.embedding?.length, 768);
});

Deno.test("skips the write when the note changed meanwhile", async () => {
  const store = new FakeStore();
  store.notes.set(NOTE_ID, { ...note });
  const racing: Embedder = {
    embedText: () => {
      store.notes.get(NOTE_ID)!.content_hash = "h2";
      return Promise.resolve(vector());
    },
  };
  assertEquals(await embedNote(NOTE_ID, { store, embedder: racing }), { status: "stale" });
  assertEquals(store.notes.get(NOTE_ID)!.embedding, undefined);
});

Deno.test("embedding text includes title, summary, tags and body", () => {
  assertEquals(noteEmbeddingText(note), "Pin versions\nReproducible builds\ndeps\n\nBody");
});

Deno.test("http: 503 without a Gemini key, 202 otherwise", async () => {
  const store = new FakeStore();
  store.notes.set(NOTE_ID, { ...note });
  const tasks: Promise<unknown>[] = [];
  const base = { store, webhookSecret: "s3cret", background: (task: Promise<unknown>) => tasks.push(task) };
  assertEquals(
    (await createEmbedHandler({ ...base, embedder: null })(webhookRequest({ note_id: NOTE_ID }))).status,
    503,
  );
  const handler = createEmbedHandler({ ...base, embedder });
  assertEquals((await handler(webhookRequest({ note_id: NOTE_ID }, "x"))).status, 401);
  assertEquals((await handler(webhookRequest({ other: 1 }))).status, 400);
  assertEquals((await handler(webhookRequest({ note_id: NOTE_ID }))).status, 202);
  await Promise.all(tasks);
  assertEquals(store.notes.get(NOTE_ID)!.embedding?.length, 768);
});
