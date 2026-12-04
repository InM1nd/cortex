// Mirror of packages/core/src/budget.ts; functions deploy without the monorepo, so this is a copy.
const encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

export function estimateTokens(text: string): number {
  return Math.ceil(utf8ByteLength(text) / 4);
}

export interface PackOmission {
  id: string;
  bytes: number;
  reason: "oversized" | "budget";
}

export interface PackResult<T> {
  packed: T[];
  omitted: PackOmission[];
  totalBytes: number;
}

export function packNotesWithinBudget<T extends { id: string; content: string }>(
  items: readonly T[],
  maxBytes: number,
  separatorBytes = 2,
): PackResult<T> {
  const budget = Math.max(0, Math.floor(maxBytes));
  const packed: T[] = [];
  const omitted: PackOmission[] = [];
  let totalBytes = 0;
  for (const item of items) {
    const bytes = utf8ByteLength(item.content);
    if (bytes > budget) {
      omitted.push({ id: item.id, bytes, reason: "oversized" });
      continue;
    }
    const cost = bytes + (packed.length > 0 ? separatorBytes : 0);
    if (totalBytes + cost > budget) {
      omitted.push({ id: item.id, bytes, reason: "budget" });
      continue;
    }
    packed.push(item);
    totalBytes += cost;
  }
  return { packed, omitted, totalBytes };
}

export interface SearchLineInput {
  id: string;
  type: string;
  project_key: string | null;
  stale: boolean;
  title: string;
  summary: string;
  token_estimate: number;
}

export function formatSearchLine(note: SearchLineInput): string {
  const project = note.project_key ?? "unassigned";
  const stale = note.stale ? "⚠ " : "";
  return `${note.id} · ${note.type} · ${project} · ${stale}${note.title} — ${note.summary} (~${note.token_estimate} tok)`;
}

const CHUNK = 0x8000;

/** Base64 without Node's Buffer; chunked so large files do not overflow the call stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
