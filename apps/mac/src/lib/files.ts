import { MAX_ATTACHMENT_BYTES } from "@cortex/core";
import type { NewFile } from "./outbox.ts";

const MIME_BY_EXTENSION: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  pdf: "application/pdf",
  json: "application/json",
  ts: "text/plain",
  tsx: "text/plain",
  js: "text/javascript",
  py: "text/x-python",
  rs: "text/plain",
  go: "text/plain",
  sql: "text/plain",
  sh: "text/plain",
  yml: "text/yaml",
  yaml: "text/yaml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
};

/** WKWebView leaves `File.type` empty for markdown and source files. */
export function guessMime(name: string, reported: string): string {
  if (reported) return reported;
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

export interface ReadFilesResult {
  files: NewFile[];
  rejected: string[];
}

export async function readFiles(list: Iterable<File>): Promise<ReadFilesResult> {
  const files: NewFile[] = [];
  const rejected: string[] = [];
  for (const file of list) {
    if (file.size === 0) rejected.push(`${file.name}: file is empty`);
    else if (file.size > MAX_ATTACHMENT_BYTES) rejected.push(`${file.name}: larger than 25 MB`);
    else files.push({ name: file.name, mime: guessMime(file.name, file.type), bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  return { files, rejected };
}
