import { UNASSIGNED_PROJECT_LABEL } from "./constants.ts";

const encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

/** About four UTF-8 bytes per token; matches Tandem's `estimateTextTokens`. */
export function estimateTokens(text: string): number {
  return Math.ceil(utf8ByteLength(text) / 4);
}

export type PackOmitReason = "oversized" | "budget";

export interface PackOmission {
  id: string;
  bytes: number;
  reason: PackOmitReason;
}

export interface PackResult<T> {
  packed: T[];
  omitted: PackOmission[];
  totalBytes: number;
}

/**
 * Greedy whole-note packer in input order. A note never gets truncated; one that does not fit is
 * skipped and later, smaller notes still get a chance. `separatorBytes` is charged between notes.
 */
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
  const project = note.project_key ?? UNASSIGNED_PROJECT_LABEL;
  const stale = note.stale ? "⚠ " : "";
  return `${note.id} · ${note.type} · ${project} · ${stale}${note.title} — ${note.summary} (~${note.token_estimate} tok)`;
}
