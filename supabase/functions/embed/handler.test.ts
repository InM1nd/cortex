import { assert, assertEquals, assertRejects } from "@std/assert";
import type { Embedder } from "../_shared/llm/types.ts";
import type { AttachmentRow, NoteContent } from "../_shared/schemas.ts";
import { ATTACHMENT_ID, FakeStore, NOTE_ID, OWNER, vector, webhookRequest } from "../_shared/test_helpers.ts";
import { CHUNK_CHARS, chunkText } from "./chunks.ts";
import type { ChunkStore } from "./chunks.ts";
import type { EmbedDeps } from "./handler.ts";
import {
  createEmbedHandler,
  embedAttachment,
  embedNote,
  MAX_CHUNKS_PER_RUN,
  noteEmbeddingText,
} from "./handler.ts";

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

const embedder = use({ embedText: () => Promise.resolve(vector()) });

function use(embedder: Embedder | null): EmbedDeps["embedder"] {
  return (ownerId) => {
    assertEquals(ownerId, OWNER);
    return Promise.resolve(embedder);
  };
}

/** In-memory ChunkStore for one attachment. */
class FakeChunks implements ChunkStore {
  rows: Array<{ id: string; content: string; embedding?: number[] }> = [];
  sync(_attachmentId: string, chunks: string[]) {
    this.rows = chunks.map((content, i) =>
      this.rows[i]?.content === content ? this.rows[i]! : { id: `${i}:${content}`, content }
    );
    return Promise.resolve();
  }
  pending(_attachmentId: string, limit: number) {
    return Promise.resolve(this.rows.filter((row) => !row.embedding).slice(0, limit));
  }
  setEmbedding(id: string, embedding: number[]) {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row) row.embedding = embedding;
    return Promise.resolve();
  }
}
const chunks = new FakeChunks();

const attachment: AttachmentRow = {
  id: ATTACHMENT_ID,
  owner_id: OWNER,
  storage_path: `${OWNER}/a.md`,
  filename: "a.md",
  mime: "text/markdown",
  bytes: 1,
  sha256: null,
  summary: "Summary",
  extracted_text: "Body",
  status: "ready",
};

Deno.test("embeds a note and stores it when content is unchanged", async () => {
  const store = new FakeStore();
  store.notes.set(NOTE_ID, { ...note });
  assertEquals(await embedNote(NOTE_ID, { store, chunks, embedder }), { status: "embedded" });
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
  assertEquals(await embedNote(NOTE_ID, { store, chunks, embedder: use(racing) }), { status: "stale" });
  assertEquals(store.notes.get(NOTE_ID)!.embedding, undefined);
});

Deno.test("skips notes and attachments whose owner has no Gemini key", async () => {
  const store = new FakeStore();
  store.notes.set(NOTE_ID, { ...note });
  store.attachments.set(ATTACHMENT_ID, { ...attachment });
  const deps = { store, chunks: new FakeChunks(), embedder: use(null) };
  assertEquals(await embedNote(NOTE_ID, deps), { status: "skipped" });
  assertEquals(await embedAttachment(ATTACHMENT_ID, deps), { status: "skipped" });
});

Deno.test("embedding text includes title, summary, tags and body", () => {
  assertEquals(noteEmbeddingText(note), "Pin versions\nReproducible builds\ndeps\n\nBody");
});

Deno.test("http: authenticates, validates and embeds in the background", async () => {
  const store = new FakeStore();
  store.notes.set(NOTE_ID, { ...note });
  const tasks: Promise<unknown>[] = [];
  const base = {
    store,
    chunks,
    webhookSecret: "s3cret",
    background: (task: Promise<unknown>) => tasks.push(task),
  };
  const handler = createEmbedHandler({ ...base, embedder });
  assertEquals((await handler(webhookRequest({ note_id: NOTE_ID }, "x"))).status, 401);
  assertEquals((await handler(webhookRequest({ other: 1 }))).status, 400);
  assertEquals((await handler(webhookRequest({ note_id: NOTE_ID }))).status, 202);
  await Promise.all(tasks);
  assertEquals(store.notes.get(NOTE_ID)!.embedding?.length, 768);
});

Deno.test("skips a note nobody has written in, embeds a title-only one", async () => {
  const store = new FakeStore();
  store.notes.set(NOTE_ID, { ...note, title: "Untitled note", summary: "", body_md: " \n" });
  assertEquals(await embedNote(NOTE_ID, { store, chunks, embedder }), { status: "skipped" });
  store.notes.set(NOTE_ID, { ...note, title: "Buy milk", summary: "", body_md: "" });
  assertEquals(await embedNote(NOTE_ID, { store, chunks, embedder }), { status: "embedded" });
});

Deno.test("chunkText: short text is one chunk, blank text is none", () => {
  assertEquals(chunkText(" one\ntwo "), ["one\ntwo"]);
  assertEquals(chunkText(" \n "), []);
});

Deno.test("chunkText: overlapping chunks cover the whole text and start and end at words", () => {
  const words = Array.from({ length: 3000 }, (_, i) => `слово${i}`);
  const text = words.join(" ");
  const result = chunkText(text);
  let covered = 0;
  for (const chunk of result) {
    assert(chunk.length <= CHUNK_CHARS);
    const at = text.indexOf(chunk);
    assert(at >= 0 && at <= covered, "no gap between chunks");
    assert(covered === 0 || covered - at > 100, "chunks overlap");
    assert(chunk.split(" ").every((word) => /^слово\d+$/.test(word)), "words stay whole");
    covered = at + chunk.length;
  }
  assertEquals(covered, text.length);
  assert(words.every((word) => result.some((chunk) => chunk.split(" ").includes(word))));
});

Deno.test("chunkText: prefers a paragraph break and never splits a surrogate pair", () => {
  const paragraph = "a ".repeat(600).trim();
  assertEquals(chunkText(`${paragraph}\n\n${paragraph}`)[0], paragraph);
  for (const prefix of ["", "x"]) {
    const result = chunkText(prefix + "😀".repeat(3000));
    assert(result.length > 3 && result.every((chunk) => chunk.isWellFormed()));
  }
});

Deno.test("attachment: a run embeds a limited number of chunks, a failed one resumes", async () => {
  const store = new FakeStore();
  store.settings = { ...store.settings, embed_model: "model-b" };
  store.attachments.set(ATTACHMENT_ID, { ...attachment, extracted_text: "word ".repeat(10_000) });
  const chunks = new FakeChunks();
  const texts: string[] = [];
  let failAt = 5;
  const flaky: Embedder = {
    embedText: (text, options) => {
      if (texts.length === failAt) return Promise.reject(new Error("429"));
      assertEquals(options, { taskType: "RETRIEVAL_DOCUMENT", model: "model-b" });
      texts.push(text);
      return Promise.resolve(vector());
    },
  };
  const deps = { store, chunks, embedder: use(flaky) };
  const embedded = () => chunks.rows.filter((row) => row.embedding).length;

  await assertRejects(() => embedAttachment(ATTACHMENT_ID, deps));
  assertEquals(embedded(), 5);
  assert(texts[0]!.startsWith("a.md\n\nSummary\n\nword word"));
  failAt = Infinity;
  assertEquals(await embedAttachment(ATTACHMENT_ID, deps), { status: "embedded" });
  assertEquals(embedded(), 5 + MAX_CHUNKS_PER_RUN);
  await embedAttachment(ATTACHMENT_ID, deps);
  assertEquals(embedded(), chunks.rows.length);
  assertEquals(texts.length, chunks.rows.length);
});

Deno.test("attachment: a file that is not ready is left alone", async () => {
  const store = new FakeStore();
  const chunks = new FakeChunks();
  store.attachments.set(ATTACHMENT_ID, { ...attachment, status: "processing" });
  assertEquals(await embedAttachment(ATTACHMENT_ID, { store, chunks, embedder }), { status: "skipped" });
  assertEquals(chunks.rows, []);
});
