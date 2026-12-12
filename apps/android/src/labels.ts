import { projectDisplayName } from "@cortex/core";
import type {
  AttachmentStatus,
  CaptureSource,
  CaptureStatus,
  LinkKind,
  NoteReuseStatus,
  NoteStatus,
  NoteType,
  PromotionStatus,
  TriageProvider,
} from "@cortex/core";
import type { NotesGrouping, Tone } from "./theme";

export type { Tone } from "./theme";

export const captureStatusLabel: Record<CaptureStatus, { text: string; tone: Tone }> = {
  queued: { text: "Queued", tone: "muted" },
  transcribing: { text: "Transcribing", tone: "warning" },
  triaging: { text: "Triaging", tone: "warning" },
  proposed: { text: "Ready for review", tone: "success" },
  accepted: { text: "Accepted", tone: "success" },
  discarded: { text: "Discarded", tone: "faint" },
  failed: { text: "Failed", tone: "danger" },
};

export const noteStatusLabel: Record<NoteStatus, string> = {
  inbox: "Inbox",
  proposed: "Proposed",
  draft: "Draft",
  active: "Active",
  done: "Done",
  archived: "Archived",
};

export const reuseStatusLabel: Record<NoteReuseStatus, { text: string; tone: Tone }> = {
  proven: { text: "Proven", tone: "success" },
  none: { text: "No reuse", tone: "faint" },
  unassessed: { text: "Reuse unassessed", tone: "warning" },
};

/** "Proven", "Done · No reuse", "Done · Reuse unassessed" — the reuse outcome of a (done) note. */
export function reuseOutcomeLabel(note: { status: NoteStatus; reuse_status?: NoteReuseStatus | null }): { text: string; tone: Tone } | null {
  const reuse = note.reuse_status ? reuseStatusLabel[note.reuse_status] : null;
  if (!reuse) return note.status === "done" ? { text: "Done", tone: "soft" } : null;
  return note.status === "done" && note.reuse_status !== "proven" ? { ...reuse, text: `Done · ${reuse.text}` } : reuse;
}

// Tandem board columns as the connector writes them to promotions.card_status.
const CARD_STATUS: Record<string, { text: string; tone: Tone }> = {
  backlog: { text: "Backlog", tone: "muted" },
  ready: { text: "Ready", tone: "soft" },
  inProgress: { text: "In progress", tone: "soft" },
  inReview: { text: "In review", tone: "soft" },
  blocked: { text: "Blocked", tone: "warning" },
  completed: { text: "Completed", tone: "success" },
  done: { text: "Done", tone: "success" },
  cancelled: { text: "Cancelled on board", tone: "danger" },
};
/** Unknown columns fall back to the raw value. */
export const cardStatusLabel = (status: string): { text: string; tone: Tone } => CARD_STATUS[status] ?? { text: status, tone: "muted" };

export const providerLabel: Record<TriageProvider, string> = { anthropic: "Anthropic", gemini: "Gemini", openai: "OpenAI" };

export const noteTypeLabel: Record<NoteType, string> = {
  idea: "Idea",
  task: "Task",
  note: "Note",
  research: "Research",
  solution: "Solution",
  pattern: "Pattern",
  rule: "Rule",
  snippet: "Snippet",
  decision: "Decision (ADR)",
  template: "Template",
  resource: "Resource",
  project: "Project",
};

export const promotionLabel: Record<PromotionStatus, { text: string; tone: Tone }> = {
  pending: { text: "Board: pending", tone: "warning" },
  claimed: { text: "Board: claimed", tone: "soft" },
  created: { text: "On board", tone: "success" },
  failed: { text: "Board: failed", tone: "danger" },
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const effortLabel = { low: "Low", medium: "Medium", high: "High" } as const;

/** Audio retention choices; "Forever" maps to the DB maximum (3650 days), the CHECK allows 1..3650. */
export const RETENTION = [
  { days: 7, label: "7 days" },
  { days: 14, label: "14 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 3650, label: "Forever" },
] as const;

/** e.g. "5 Dec, 14:30". */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** e.g. "05/12/2026". */
export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB");
}

export function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Compact age for row metadata: "now", "18m", "3h", "Wed", "4 Dec". */
export function relativeTime(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  const diff = Math.max(0, now - then);
  if (diff < MINUTE) return "now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
  const date = new Date(then);
  if (diff < 7 * DAY) return date.toLocaleDateString("en-GB", { weekday: "short" });
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** Long age for detail views: "just now", "18 min ago", "3 h ago", "yesterday", "4 days ago", then the date. */
export function timeAgo(iso: string, now = Date.now()): string {
  const diff = Math.max(0, now - Date.parse(iso));
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`;
  const days = Math.floor(diff / DAY);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export const DAY_GROUPS = ["Today", "Yesterday", "This week", "Earlier"] as const;
export type DayGroup = (typeof DAY_GROUPS)[number];

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Calendar-day bucket in local time; "This week" is the 7 days before yesterday. */
export function dayGroup(iso: string, now = new Date()): DayGroup {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(iso))) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "This week";
  return "Earlier";
}

/** Groups (already sorted) notes by day, in Today, Yesterday, This week, Earlier order; empty groups dropped. */
export function groupNotesByDay<T extends { updated_at: string }>(
  notes: readonly T[],
  now = new Date(),
): { group: DayGroup; notes: T[] }[] {
  const buckets = new Map<DayGroup, T[]>(DAY_GROUPS.map((group) => [group, []]));
  for (const note of notes) buckets.get(dayGroup(note.updated_at, now))?.push(note);
  return DAY_GROUPS.flatMap((group) => {
    const list = buckets.get(group) ?? [];
    return list.length > 0 ? [{ group, notes: list }] : [];
  });
}

export interface NoteGroup<T> {
  key: string;
  title: string;
  /** Set when grouped by project (header shows the project glyph). */
  projectKey?: string | null;
  notes: T[];
}

/**
 * Groups (already sorted) notes for the Notes list. Date: Today, Yesterday, This week, Earlier.
 * Project: projects by label, then Shared, then No project. Type: note-type order. None: one group.
 */
export function groupNotes<T extends { updated_at: string; project_key: string | null; type: NoteType }>(
  notes: readonly T[],
  by: NotesGrouping,
  now = new Date(),
  projectName: (key: string | null) => string = projectDisplayName,
): NoteGroup<T>[] {
  if (by === "none") return notes.length > 0 ? [{ key: "all", title: "All notes", notes: [...notes] }] : [];
  if (by === "date") return groupNotesByDay(notes, now).map((g) => ({ key: g.group, title: g.group, notes: g.notes }));
  if (by === "type") {
    const order = Object.keys(noteTypeLabel) as NoteType[];
    return order.flatMap((type) => {
      const list = notes.filter((note) => note.type === type);
      return list.length > 0 ? [{ key: type, title: noteTypeLabel[type], notes: list }] : [];
    });
  }
  const buckets = new Map<string | null, T[]>();
  for (const note of notes) buckets.set(note.project_key, [...(buckets.get(note.project_key) ?? []), note]);
  const rank = (key: string | null) => (key === null ? 2 : key === "_shared" ? 1 : 0);
  return [...buckets.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || projectName(a).localeCompare(projectName(b)))
    .map(([key, list]) => ({ key: key ?? "__none__", title: projectName(key), projectKey: key, notes: list }));
}

export const sourceLabel: Record<CaptureSource, string> = {
  android: "Android",
  mac: "Mac",
  mcp: "MCP",
  share: "Share sheet",
  tandem: "Tandem",
};

export const linkKindLabel: Record<LinkKind, string> = {
  relates: "Related",
  derived_from: "Derived from",
  duplicates: "Duplicates",
  implements: "Implements",
  supersedes: "Replaces",
};

const linkInLabel: Record<LinkKind, string> = {
  relates: "Related",
  derived_from: "Source for",
  duplicates: "Duplicated by",
  implements: "Implemented by",
  supersedes: "Replaced by",
};

/** Section label for a link as seen from this note ("out": this note -> other). */
export function linkGroupLabel(kind: string, direction: "out" | "in"): string {
  const labels = direction === "out" ? linkKindLabel : linkInLabel;
  return labels[kind as LinkKind] ?? kind;
}

export const attachmentStatusLabel: Record<AttachmentStatus, { text: string; tone: Tone }> = {
  queued: { text: "queued", tone: "muted" },
  processing: { text: "processing", tone: "warning" },
  ready: { text: "ready", tone: "success" },
  failed: { text: "failed", tone: "danger" },
};

/** `plural(2, "capture")` -> "2 captures". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
