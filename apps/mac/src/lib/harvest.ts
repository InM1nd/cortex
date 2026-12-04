import { SHARED_PROJECT_KEY, type NoteSource, type NoteStatus, type NoteType } from "@cortex/core";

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

export interface HarvestGroup {
  project_key: string | null;
  notes: HarvestDraft[];
  tokens: number;
}

/** By project: named projects alphabetically, then `_shared`, then unassigned; newest note first. */
export function groupHarvestDrafts(drafts: readonly HarvestDraft[]): HarvestGroup[] {
  const groups = new Map<string | null, HarvestDraft[]>();
  for (const draft of drafts) {
    const list = groups.get(draft.project_key) ?? [];
    list.push(draft);
    groups.set(draft.project_key, list);
  }
  const rank = (key: string | null): number => (key === null ? 2 : key === SHARED_PROJECT_KEY ? 1 : 0);
  return [...groups.entries()]
    .map(([project_key, notes]) => ({
      project_key,
      notes: [...notes].sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
      tokens: notes.reduce((sum, n) => sum + n.token_estimate, 0),
    }))
    .sort((a, b) => rank(a.project_key) - rank(b.project_key) || (a.project_key ?? "").localeCompare(b.project_key ?? ""));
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
