// Shared with apps/android/src/lib/accept.ts (kept in sync by hand; pure logic, no platform APIs).
import {
  MAX_NOTE_BYTES,
  MAX_SUMMARY_CHARS,
  SLUG_MAX_LENGTH,
  TriageProposedItemSchema,
  findProposedProject,
  slugify,
  utf8ByteLength,
  type LinkKind,
  type NewProject,
  type NoteType,
  type ProjectIdentity,
  type TablesInsert,
  type TriageProposedItem,
} from "@cortex/core";

export interface DraftLink {
  note_id: string;
  kind: LinkKind;
  reason: string;
  enabled: boolean;
}

/** One editable proposal item in the Inbox. */
export interface ProposalDraft {
  include: boolean;
  type: NoteType;
  project_key: string | null;
  /** Project triage suggests creating; the note has no project until the user confirms it. */
  new_project: NewProject | null;
  title: string;
  summary: string;
  body_md: string;
  tags: string[];
  links: DraftLink[];
}

export function draftFromProposal(item: TriageProposedItem): ProposalDraft {
  return {
    include: true,
    type: item.type,
    project_key: item.project_key,
    new_project: item.new_project ?? null,
    title: item.title,
    summary: item.summary,
    body_md: item.body_md,
    tags: [...item.tags],
    links: item.links.map((link) => ({ ...link, enabled: true })),
  };
}

/** Drops the suggestion once its project exists (created from another capture, by hand or by an agent). */
export function resolveNewProject(draft: ProposalDraft, projects: readonly ProjectIdentity[]): ProposalDraft {
  if (!draft.new_project) return draft;
  if (draft.project_key !== null) return { ...draft, new_project: null };
  const existing = findProposedProject(draft.new_project, projects);
  return existing ? { ...draft, project_key: existing.key, new_project: null } : draft;
}

/** Suggested new projects with the number of included notes each would get. */
export function suggestedProjects(drafts: readonly ProposalDraft[]): (NewProject & { count: number })[] {
  const byKey = new Map<string, NewProject & { count: number }>();
  for (const { include, new_project } of drafts) {
    if (!include || !new_project) continue;
    const entry = byKey.get(new_project.key) ?? { ...new_project, count: 0 };
    byKey.set(new_project.key, { ...entry, count: entry.count + 1 });
  }
  return [...byKey.values()];
}

/** Moves every note that waited for `suggestedKey` into the created project (its key may differ after Edit). */
export function assignNewProject(drafts: readonly ProposalDraft[], suggestedKey: string, projectKey: string): ProposalDraft[] {
  return drafts.map((draft) => (draft.new_project?.key === suggestedKey ? { ...draft, project_key: projectKey, new_project: null } : draft));
}

export function parseTags(input: string): string[] {
  const tags = input
    .split(/[,\n#]/)
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag.length > 0);
  return [...new Set(tags)];
}

/** Human-readable problems; empty when the draft is valid. Reuses the triage item schema. */
export function validateDraft(draft: ProposalDraft): string[] {
  const parsed = TriageProposedItemSchema.omit({ confidence: true, links: true }).safeParse(draft);
  if (parsed.success) return [];
  const problems = new Set<string>();
  for (const issue of parsed.error.issues) {
    const field = String(issue.path[0] ?? "");
    if (field === "title") problems.add("Title is required (max 200 characters)");
    else if (field === "summary") problems.add(`Summary is longer than ${MAX_SUMMARY_CHARS} characters`);
    else if (field === "body_md") problems.add(`Body is larger than ${MAX_NOTE_BYTES} B`);
    else problems.add(issue.message);
  }
  return [...problems];
}

export function draftCounters(draft: Pick<ProposalDraft, "summary" | "body_md">): {
  summaryChars: number;
  bodyBytes: number;
} {
  return { summaryChars: Array.from(draft.summary).length, bodyBytes: utf8ByteLength(draft.body_md) };
}

/** `base`, then `base-2`, `base-3`, … trimmed so the result stays within the slug limit. */
export function slugCandidate(base: string, attempt: number): string {
  if (attempt === 0) return base;
  const suffix = `-${attempt + 1}`;
  return `${base.slice(0, SLUG_MAX_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
}

/** Re-accepting the same capture item updates the same note instead of duplicating it. */
export function captureDedupeKey(captureId: string, index: number): string {
  return `capture:${captureId}:${index}`;
}

export function buildNoteInsert(
  draft: ProposalDraft,
  captureId: string,
  index: number,
  slug: string,
): TablesInsert<"notes"> {
  return {
    project_key: draft.project_key,
    slug,
    type: draft.type,
    title: draft.title.trim(),
    summary: draft.summary.trim(),
    body_md: draft.body_md,
    tags: draft.tags,
    status: "active",
    origin: "capture",
    capture_id: captureId,
    dedupe_key: captureDedupeKey(captureId, index),
  };
}

export function buildLinkInserts(noteId: string, links: readonly DraftLink[]): TablesInsert<"links">[] {
  const seen = new Set<string>();
  const rows: TablesInsert<"links">[] = [];
  for (const link of links) {
    if (!link.enabled || link.note_id === noteId) continue;
    const key = `${link.note_id}:${link.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      from_id: noteId,
      to_id: link.note_id,
      kind: link.kind,
      created_by: "llm",
      confirmed: true,
      reason: link.reason || null,
    });
  }
  return rows;
}

export interface DbError {
  code?: string;
  message: string;
}

export interface AcceptApi {
  /** Upsert on `(owner_id, dedupe_key)`. */
  upsertNote(row: TablesInsert<"notes">): Promise<{ id: string } | { error: DbError }>;
  insertLink(row: TablesInsert<"links">): Promise<DbError | null>;
  setCaptureStatus(captureId: string, status: "accepted" | "discarded"): Promise<DbError | null>;
}

export const MAX_SLUG_ATTEMPTS = 25;
const UNIQUE_VIOLATION = "23505";

export interface AcceptResult {
  noteIds: string[];
  /** Links that could not be saved (e.g. the target note was deleted); not fatal. */
  skippedLinks: number;
}

/** Why these drafts can't be kept, or null. Checked before a decision is queued, not when it replays. */
export function draftsProblem(drafts: readonly ProposalDraft[]): string | null {
  const included = drafts.filter((draft) => draft.include);
  if (included.length === 0) return "Nothing selected";
  for (const draft of included) {
    const problems = validateDraft(draft);
    if (problems.length > 0) return `${draft.title || "Untitled"}: ${problems.join("; ")}`;
  }
  return null;
}

export async function acceptProposal(
  api: AcceptApi,
  captureId: string,
  drafts: readonly ProposalDraft[],
): Promise<AcceptResult> {
  const problem = draftsProblem(drafts);
  if (problem) throw new Error(problem);
  const included = drafts.map((draft, index) => ({ draft, index })).filter(({ draft }) => draft.include);

  const noteIds: string[] = [];
  let skippedLinks = 0;
  for (const { draft, index } of included) {
    const base = slugify(draft.title);
    let noteId: string | null = null;
    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS && noteId === null; attempt += 1) {
      const result = await api.upsertNote(buildNoteInsert(draft, captureId, index, slugCandidate(base, attempt)));
      if ("id" in result) noteId = result.id;
      else if (result.error.code !== UNIQUE_VIOLATION) throw new Error(result.error.message);
    }
    if (noteId === null) throw new Error(`Couldn't find a unique slug for "${draft.title}"`);
    noteIds.push(noteId);

    for (const link of buildLinkInserts(noteId, draft.links)) {
      const error = await api.insertLink(link);
      if (error && error.code !== UNIQUE_VIOLATION) skippedLinks += 1;
    }
  }

  const error = await api.setCaptureStatus(captureId, "accepted");
  if (error) throw new Error(error.message);
  return { noteIds, skippedLinks };
}
