import { assert, assertEquals } from "@std/assert";
import { fallbackExtractor } from "../_shared/llm/fallback.ts";
import { fakeProviders, OVERLOADED } from "../_shared/llm/test_providers.ts";
import type { Embedder, ExtractFileInput, FileExtractor } from "../_shared/llm/types.ts";
import type { AttachmentRow } from "../_shared/schemas.ts";
import { ATTACHMENT_ID, FakeStore, OWNER, vector, webhookRequest } from "../_shared/test_helpers.ts";
import { classifyFile, createProcessFileHandler, processFile } from "./handler.ts";
import type { ProcessFileDeps } from "./handler.ts";

function attachment(overrides: Partial<AttachmentRow> = {}): AttachmentRow {
  return {
    id: ATTACHMENT_ID,
    owner_id: OWNER,
    storage_path: `${OWNER}/notes.md`,
    filename: "notes.md",
    mime: "text/markdown",
    bytes: 10,
    sha256: null,
    summary: null,
    extracted_text: null,
    status: "queued",
    ...overrides,
  };
}

function setup(row: AttachmentRow, data: Uint8Array<ArrayBuffer>) {
  const store = new FakeStore();
  store.attachments.set(row.id, { ...row });
  store.files.set(`files/${row.storage_path}`, data);
  return store;
}

const embedder: Embedder = { embedText: () => Promise.resolve(vector()) };

function models(extractor: FileExtractor | null, embedder: Embedder | null): ProcessFileDeps["models"] {
  return (ownerId) => {
    assertEquals(ownerId, OWNER);
    return Promise.resolve({ extractor, embedder });
  };
}

function extractor(seen: ExtractFileInput[] = []): FileExtractor {
  return {
    extractFileContent(input) {
      seen.push(input);
      return Promise.resolve({ summary: "A scanned invoice", extracted_text: "Total: 10 EUR" });
    },
  };
}

Deno.test("plain text is read directly, without the model", async () => {
  const store = setup(attachment(), new TextEncoder().encode("﻿# Deploy notes\n\nUse supabase db push."));
  const seen: ExtractFileInput[] = [];
  const outcome = await processFile(ATTACHMENT_ID, { store, models: models(extractor(seen), embedder) });
  assertEquals(outcome, { status: "ready", method: "text", embedded: true });
  const row = store.attachments.get(ATTACHMENT_ID)!;
  assertEquals(row.status, "ready");
  assertEquals(row.summary, "Deploy notes");
  assertEquals(row.extracted_text, "# Deploy notes\n\nUse supabase db push.");
  assertEquals(row.embedding?.length, 768);
  assertEquals(row.sha256?.length, 64);
  assertEquals(seen.length, 0);
});

Deno.test("PDFs and images go to Gemini extraction", async () => {
  for (const [filename, mime] of [["invoice.pdf", "application/pdf"], ["photo.jpg", "image/jpeg"]] as const) {
    const store = setup(
      attachment({ filename, mime, storage_path: `${OWNER}/${filename}` }),
      new Uint8Array([1, 2]),
    );
    const seen: ExtractFileInput[] = [];
    const outcome = await processFile(ATTACHMENT_ID, { store, models: models(extractor(seen), embedder) });
    assertEquals(outcome, { status: "ready", method: "gemini", embedded: true });
    assertEquals(seen[0]!.mimeType, mime);
    assertEquals(seen[0]!.model, "gemini-3.5-flash");
    assertEquals(store.attachments.get(ATTACHMENT_ID)!.summary, "A scanned invoice");
  }
});

Deno.test("overload: PDFs and images fall back to another model, or fail with the first error", async () => {
  for (const [filename, mime] of [["a.pdf", "application/pdf"], ["a.png", "image/png"]] as const) {
    const row = attachment({ filename, mime, storage_path: `${OWNER}/${filename}` });
    const answer = JSON.stringify({ summary: "From Claude", extracted_text: "text" });
    const paid = fakeProviders({ "claude-opus-5-5": answer }, ["gemini", "anthropic"]);
    const ready = setup(row, new Uint8Array([1]));
    const outcome = await processFile(ATTACHMENT_ID, {
      store: ready,
      models: models(fallbackExtractor(paid), embedder),
    });
    assertEquals(outcome.status, "ready");
    assertEquals(ready.attachments.get(ATTACHMENT_ID)!.summary, "From Claude");
    assertEquals(paid.calls.length, 4);

    const free = fakeProviders({});
    const failed = setup(row, new Uint8Array([1]));
    assertEquals(
      await processFile(ATTACHMENT_ID, { store: failed, models: models(fallbackExtractor(free), embedder) }),
      { status: "failed", error: OVERLOADED.message },
    );
    assertEquals(free.calls.length, 3);
  }
});

Deno.test("unsupported types and missing keys fail the attachment", async () => {
  const zip = setup(
    attachment({ filename: "a.zip", mime: "application/zip", storage_path: `${OWNER}/a.zip` }),
    new Uint8Array([1]),
  );
  const outcome = await processFile(ATTACHMENT_ID, { store: zip, models: models(extractor(), embedder) });
  assertEquals(outcome.status, "failed");
  assert(zip.attachments.get(ATTACHMENT_ID)!.error?.includes("unsupported"));

  const pdf = setup(
    attachment({ filename: "a.pdf", mime: "application/pdf", storage_path: `${OWNER}/a.pdf` }),
    new Uint8Array([1]),
  );
  const noKey: ProcessFileDeps = { store: pdf, models: models(null, null) };
  assertEquals((await processFile(ATTACHMENT_ID, noKey)).status, "failed");
  assertEquals(pdf.attachments.get(ATTACHMENT_ID)!.status, "failed");
});

Deno.test("embedding failure still leaves the attachment ready for full-text search", async () => {
  const store = setup(attachment(), new TextEncoder().encode("hello"));
  const failing: Embedder = { embedText: () => Promise.reject(new Error("quota")) };
  assertEquals(await processFile(ATTACHMENT_ID, { store, models: models(null, failing) }), {
    status: "ready",
    method: "text",
    embedded: false,
  });
});

Deno.test("already processed attachments are skipped", async () => {
  const store = setup(attachment({ status: "ready" }), new Uint8Array([1]));
  assertEquals(await processFile(ATTACHMENT_ID, { store, models: models(null, embedder) }), {
    status: "skipped",
  });
});

Deno.test("classifyFile", () => {
  assertEquals(classifyFile("text/plain; charset=utf-8", "a.txt"), "text");
  assertEquals(classifyFile("application/json", "a.json"), "text");
  assertEquals(classifyFile("application/octet-stream", "main.rs"), "text");
  assertEquals(classifyFile("application/octet-stream", "Dockerfile"), "text");
  assertEquals(classifyFile("application/pdf", "a.pdf"), "gemini");
  assertEquals(classifyFile("image/webp", "a.webp"), "gemini");
  assertEquals(classifyFile("application/zip", "a.zip"), "unsupported");
});

Deno.test("http: webhook auth and 202", async () => {
  const store = setup(attachment(), new TextEncoder().encode("x"));
  const tasks: Promise<unknown>[] = [];
  const handler = createProcessFileHandler({
    store,
    models: models(null, null),
    webhookSecret: "s3cret",
    background: (task) => tasks.push(task),
  });
  assertEquals((await handler(webhookRequest({ attachment_id: ATTACHMENT_ID }, "bad"))).status, 401);
  assertEquals((await handler(webhookRequest({}))).status, 400);
  assertEquals((await handler(webhookRequest({ attachment_id: ATTACHMENT_ID }))).status, 202);
  await Promise.all(tasks);
  assertEquals(store.attachments.get(ATTACHMENT_ID)!.status, "ready");
});
