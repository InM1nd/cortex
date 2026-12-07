import type { NoteSource, NoteStatus, NoteType } from "@cortex/core";

export interface HarvestDraft {
  id: string;
  project_key: string | null;
  type: NoteType;
  title: string;
  summary: string;
  body_md: string;
  source: NoteSource;
  token_estimate: number;
  version: number;
  updated_at: string;
}

export type HarvestDecision = "accept" | "reject";

export interface BatchStatusUpdate {
  ids: string[];
  /** Guarded by `status = 'draft'` so a note already reviewed elsewhere is left alone. */
  from: "draft";
  patch: { status: Extract<NoteStatus, "active" | "archived"> };
}

export function batchPayload(notes: readonly Pick<HarvestDraft, "id">[], decision: HarvestDecision): BatchStatusUpdate | null {
  const ids = [...new Set(notes.map((n) => n.id))];
  if (ids.length === 0) return null;
  return { ids, from: "draft", patch: { status: decision === "accept" ? "active" : "archived" } };
}

/** Human-readable source line, e.g. `owner/repo · src/x.ts @ abc1234`. */
export function formatSource(source: NoteSource): string | null {
  const parts: string[] = [];
  if (source.repo_key) parts.push(source.repo_key);
  if (source.path) parts.push(source.symbol ? `${source.path}#${source.symbol}` : source.path);
  const location = parts.join(" · ");
  const commit = source.commit ? `@ ${source.commit.slice(0, 7)}` : "";
  const text = [location, commit].filter(Boolean).join(" ");
  return text || null;
}
