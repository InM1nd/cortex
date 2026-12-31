import { sha256Hex } from "../_shared/budget.ts";
import { MAX_EXTRACTED_CHARS } from "../_shared/llm/extract.ts";
import type { Embedder, FileExtractor } from "../_shared/llm/types.ts";
import { FileWebhookSchema, MAX_ATTACHMENT_BYTES } from "../_shared/schemas.ts";
import type { AttachmentRow } from "../_shared/schemas.ts";
import { assertOwnedStoragePath } from "../_shared/security.ts";
import type { CortexStore } from "../_shared/store.ts";
import {
  errorMessage,
  json,
  PAYLOAD_TOO_LARGE,
  payloadTooLarge,
  readJson,
  verifyWebhookSecret,
} from "../_shared/supabase.ts";

export interface FileModels {
  extractor: FileExtractor | null;
  embedder: Embedder | null;
}

export interface ProcessFileDeps {
  store: CortexStore;
  /** Models behind the owner's API keys, or the server's where the owner has none. */
  models(ownerId: string): Promise<FileModels>;
}

export type ProcessFileOutcome =
  | { status: "not_found" | "skipped" }
  | { status: "ready"; method: "text" | "gemini"; embedded: boolean }
  | { status: "failed"; error: string };

const TEXT_MIME = new Set([
  "application/json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/javascript",
  "application/typescript",
  "application/x-sh",
  "application/sql",
  "application/x-ndjson",
]);

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "mdx",
  "rst",
  "csv",
  "tsv",
  "log",
  "json",
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "ini",
  "env",
  "xml",
  "html",
  "css",
  "scss",
  "sql",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "php",
  "lua",
  "dart",
  "vue",
  "svelte",
  "graphql",
  "proto",
  "dockerfile",
  "makefile",
  "gradle",
  "tf",
  "nix",
]);

const GEMINI_MIME = /^(application\/pdf|image\/(png|jpeg|webp|heic|heif|gif))$/;

export function classifyFile(mime: string, filename: string): "text" | "gemini" | "unsupported" {
  const type = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  if (GEMINI_MIME.test(type)) return "gemini";
  if (type.startsWith("text/") || TEXT_MIME.has(type)) return "text";
  const name = filename.toLowerCase();
  const extension = name.includes(".") ? name.split(".").pop() ?? "" : name;
  return TEXT_EXTENSIONS.has(extension) ? "text" : "unsupported";
}

function firstLineSummary(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, "").trim()).find((l) => l.length > 0) ?? "";
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

async function extract(
  attachment: AttachmentRow,
  data: Uint8Array<ArrayBuffer>,
  extractor: FileExtractor | null,
  model: string,
): Promise<{ method: "text" | "gemini"; summary: string; extracted_text: string }> {
  const kind = classifyFile(attachment.mime, attachment.filename);
  if (kind === "text") {
    const text = new TextDecoder("utf-8").decode(data).replace(/^﻿/, "");
    return {
      method: "text",
      summary: firstLineSummary(text),
      extracted_text: text.slice(0, MAX_EXTRACTED_CHARS),
    };
  }
  if (kind === "gemini") {
    if (!extractor) throw new Error("GEMINI_API_KEY is not configured; cannot read PDFs or images");
    const extracted = await extractor.extractFileContent({
      data,
      mimeType: attachment.mime,
      filename: attachment.filename,
      model,
    });
    return { method: "gemini", ...extracted };
  }
  throw new Error(`unsupported file type ${attachment.mime} (${attachment.filename})`);
}

export async function processFile(attachmentId: string, deps: ProcessFileDeps): Promise<ProcessFileOutcome> {
  const { store } = deps;
  const attachment = await store.getAttachment(attachmentId);
  if (!attachment) return { status: "not_found" };
  if (!(await store.claimAttachment(attachment.id, ["queued", "failed"], "processing"))) {
    return { status: "skipped" };
  }

  try {
    assertOwnedStoragePath(attachment.owner_id, attachment.storage_path);
    const data = await store.download("files", attachment.storage_path);
    if (data.byteLength > MAX_ATTACHMENT_BYTES) throw new Error(`file exceeds ${MAX_ATTACHMENT_BYTES} bytes`);
    const settings = await store.getSettings(attachment.owner_id);
    const { extractor, embedder } = await deps.models(attachment.owner_id);
    const { method, summary, extracted_text } = await extract(
      attachment,
      data,
      extractor,
      settings.transcribe_model,
    );

    let embedding: number[] | null = null;
    if (embedder) {
      try {
        embedding = await embedder.embedText(
          `${attachment.filename}\n${summary}\n\n${extracted_text}`.slice(0, 8000),
          { taskType: "RETRIEVAL_DOCUMENT", model: settings.embed_model },
        );
      } catch (error) {
        console.warn("attachment embedding failed; full-text search still works:", errorMessage(error));
      }
    }

    await store.updateAttachment(attachment.id, {
      status: "ready",
      summary,
      extracted_text,
      embedding,
      sha256: attachment.sha256 ?? await sha256Hex(data),
      error: null,
    });
    return { status: "ready", method, embedded: embedding !== null };
  } catch (error) {
    const message = errorMessage(error);
    await store.updateAttachment(attachment.id, { status: "failed", error: message });
    return { status: "failed", error: message };
  }
}

export interface HttpDeps extends ProcessFileDeps {
  webhookSecret: string | undefined;
  background(task: Promise<unknown>): void;
}

export function createProcessFileHandler(deps: HttpDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
    if (!verifyWebhookSecret(req, deps.webhookSecret)) return json({ error: "unauthorized" }, 401);
    const raw = await readJson(req);
    if (raw === PAYLOAD_TOO_LARGE) return payloadTooLarge();
    const body = FileWebhookSchema.safeParse(raw);
    if (!body.success) return json({ error: "expected { attachment_id: uuid }" }, 400);
    deps.background(processFile(body.data.attachment_id, deps));
    return json({ accepted: true, attachment_id: body.data.attachment_id }, 202);
  };
}
