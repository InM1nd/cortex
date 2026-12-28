import type { CaptureStatus, NoteType, PromotionStatus, SecretAction, SecretKind, TriageEffort } from "@cortex/core";
import { projectStyles } from "./lib/projectStyle.ts";

// English copy for the Mac app (apps/android/src/labels.ts stays Russian); colors map to CSS tokens.
export const captureStatusLabel: Record<CaptureStatus, { text: string; tone: Tone }> = {
  queued: { text: "Queued", tone: "muted" },
  transcribing: { text: "Transcribing", tone: "accent" },
  triaging: { text: "Triaging", tone: "accent" },
  proposed: { text: "Ready for review", tone: "success" },
  accepted: { text: "Accepted", tone: "success" },
  discarded: { text: "Discarded", tone: "faint" },
  failed: { text: "Failed", tone: "danger" },
};

export type Tone = "muted" | "faint" | "accent" | "success" | "warning" | "danger";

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
  claimed: { text: "Board: claimed", tone: "accent" },
  created: { text: "On board", tone: "success" },
  failed: { text: "Board: failed", tone: "danger" },
};

export const secretKindLabel: Record<SecretKind, string> = { value: "Password or key", env: ".env", file: "File" };

/** Access-log entries. `run` and `write` come from the `brain` CLI and agents. */
export const secretActionLabel: Record<SecretAction, string> = {
  create: "Created",
  update: "Changed",
  delete: "Deleted",
  run: "Used in a command",
  write: "Written to a file",
  show: "Shown or copied",
  allow: "Agents allowed",
  deny: "Agents blocked",
};

export const effortLabel: Record<TriageEffort, string> = { low: "Low", medium: "Medium", high: "High" };

// DB columns are typed as plain strings, so these lookups fall back to the raw value.
const LINK_KIND: Record<string, string> = {
  relates: "relates to",
  derived_from: "derived from",
  duplicates: "duplicates",
  implements: "implements",
  supersedes: "supersedes",
};
const NOTE_STATUS: Record<string, { text: string; tone: Tone }> = {
  inbox: { text: "Inbox", tone: "muted" },
  proposed: { text: "Proposed", tone: "warning" },
  draft: { text: "Draft", tone: "warning" },
  active: { text: "Active", tone: "success" },
  done: { text: "Done", tone: "accent" },
  archived: { text: "Archived", tone: "faint" },
};
const REUSE_STATUS: Record<string, { text: string; tone: Tone }> = {
  proven: { text: "Proven", tone: "success" },
  none: { text: "No reuse", tone: "faint" },
  unassessed: { text: "Reuse unassessed", tone: "warning" },
};
// Tandem board columns as the connector writes them to promotions.card_status.
const CARD_STATUS: Record<string, { text: string; tone: Tone }> = {
  backlog: { text: "Backlog", tone: "muted" },
  ready: { text: "Ready", tone: "accent" },
  inProgress: { text: "In progress", tone: "accent" },
  inReview: { text: "In review", tone: "accent" },
  blocked: { text: "Blocked", tone: "warning" },
  completed: { text: "Completed", tone: "success" },
  done: { text: "Done", tone: "success" },
  cancelled: { text: "Cancelled on board", tone: "danger" },
};
const ATTACHMENT_STATUS: Record<string, { text: string; tone: Tone }> = {
  queued: { text: "Queued", tone: "muted" },
  processing: { text: "Processing", tone: "accent" },
  ready: { text: "Ready", tone: "success" },
  failed: { text: "Failed", tone: "danger" },
};
const SOURCE: Record<string, string> = { android: "Android", mac: "Mac", mcp: "MCP", share: "Share sheet", tandem: "Tandem" };
const PROVIDER: Record<string, string> = { anthropic: "Anthropic", gemini: "Gemini", openai: "OpenAI" };

export const linkKindLabel = (kind: string): string => LINK_KIND[kind] ?? kind;

// Heading for a group of connections, read from this note's side ("Implemented by" for incoming implements).
const LINK_GROUP_OUT: Record<string, string> = { relates: "Related", derived_from: "Derived from", duplicates: "Duplicates", implements: "Implements", supersedes: "Replaces" };
const LINK_GROUP_IN: Record<string, string> = { relates: "Related", derived_from: "Source for", duplicates: "Duplicated by", implements: "Implemented by", supersedes: "Replaced by" };
export const linkGroupLabel = (kind: string, direction: "out" | "in"): string => (direction === "out" ? LINK_GROUP_OUT : LINK_GROUP_IN)[kind] ?? kind;
export const noteStatusLabel = (status: string) => NOTE_STATUS[status] ?? { text: status, tone: "muted" as Tone };
export const reuseStatusLabel = (status: string) => REUSE_STATUS[status] ?? { text: status, tone: "muted" as Tone };
export const cardStatusLabel = (status: string) => CARD_STATUS[status] ?? { text: status, tone: "muted" as Tone };
/** "Proven", "Done · No reuse", "Done · Reuse unassessed" — the reuse outcome of a (done) note. */
export function reuseOutcomeLabel(note: { status: string; reuse_status: string | null }): { text: string; tone: Tone } | null {
  if (note.reuse_status === null) return note.status === "done" ? noteStatusLabel("done") : null;
  const reuse = reuseStatusLabel(note.reuse_status);
  return note.status === "done" && note.reuse_status !== "proven" ? { ...reuse, text: `Done · ${reuse.text}` } : reuse;
}
export const attachmentStatusLabel = (status: string) => ATTACHMENT_STATUS[status] ?? { text: status, tone: "muted" as Tone };
export const sourceLabel = (source: string): string => SOURCE[source] ?? source;
export const providerLabel = (provider: string): string => PROVIDER[provider] ?? provider;

// Stable project colors: the UI is neutral, so projects carry the only hue besides the accent.
// A hue picked in the sidebar (projectStyle.ts) wins over the hashed one.
export const PROJECT_HUES = [250, 160, 90, 300, 200, 130, 340, 60, 25, 280, 110, 180, 225, 320, 5, 75];
export function projectColor(key: string | null): string {
  if (key === null) return "oklch(0.55 0 0)";
  const picked = projectStyles()[key]?.hue;
  if (picked !== undefined) return `oklch(0.72 0.13 ${picked})`;
  if (key === "_shared") return "oklch(0.7 0 0)";
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `oklch(0.74 0.11 ${PROJECT_HUES[hash % PROJECT_HUES.length]})`;
}

/** Emoji picked for a project, if any. */
export const projectIcon = (key: string | null): string | undefined => (key === null ? undefined : projectStyles()[key]?.icon);

/** "now", "18m", "3h", "Wed", "4 Dec" — short, for lists. */
export function relativeTime(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  const date = new Date(iso);
  if (minutes < 60 * 24 * 6) return date.toLocaleDateString(DATE_LOCALE, { weekday: "short" });
  return date.toLocaleDateString(DATE_LOCALE, { day: "numeric", month: "short" });
}

/** "just now", "18m ago", "3h ago", "Wed", "4 Dec" — for sentences. */
export function timeAgo(iso: string, now = Date.now()): string {
  const short = relativeTime(iso, now);
  if (short === "now") return "just now";
  return /^\d+[mh]$/.test(short) ? `${short} ago` : short;
}

/** List section for a timestamp: Today / Yesterday / This week / Earlier. */
export function dayGroup(iso: string, now = new Date()): string {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = Date.parse(iso);
  if (t >= start) return "Today";
  if (t >= start - 86_400_000) return "Yesterday";
  if (t >= start - 6 * 86_400_000) return "This week";
  return "Earlier";
}

/** `plural(3, "draft")` → "3 drafts". Irregular plurals pass `many`. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export const MODEL_PRESETS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gemini-3.5-flash", "gpt-5-mini"] as const;

export const RETENTION = [
  { days: 7, label: "7 days" },
  { days: 14, label: "14 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 3650, label: "Forever" },
] as const;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** English month names, 24-hour clock ("4 Dec, 14:05"). */
const DATE_LOCALE = "en-GB";

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(DATE_LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export type NoteGrouping = "date" | "project" | "type" | "none";

/**
 * Splits an already-sorted list into labelled groups, keeping order inside each group.
 * Project groups follow `projectOrder` (unknown keys after it, no project last); type groups follow `typeOrder`.
 */
export function groupNotes<T extends { updated_at: string; project_key: string | null; type: NoteType }>(
  notes: readonly T[],
  by: NoteGrouping,
  { projectOrder = [], typeOrder = [], now = new Date() }: { projectOrder?: readonly string[]; typeOrder?: readonly NoteType[]; now?: Date } = {},
): { key: string; project?: string | null; type?: NoteType; notes: T[] }[] {
  if (by === "none") return notes.length > 0 ? [{ key: "all", notes: [...notes] }] : [];
  const groups = new Map<string, { key: string; project?: string | null; type?: NoteType; notes: T[] }>();
  for (const note of notes) {
    const key = by === "date" ? dayGroup(note.updated_at, now) : by === "type" ? note.type : (note.project_key ?? "\u0000none");
    const group = groups.get(key) ?? { key, ...(by === "project" ? { project: note.project_key } : by === "type" ? { type: note.type } : {}), notes: [] };
    group.notes.push(note);
    groups.set(key, group);
  }
  const list = [...groups.values()];
  if (by === "date") {
    const order = ["Today", "Yesterday", "This week", "Earlier"];
    list.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  } else if (by === "project") {
    const rank = (g: { project?: string | null }) => (g.project == null ? 1e9 : projectOrder.indexOf(g.project) === -1 ? 1e8 : projectOrder.indexOf(g.project));
    list.sort((a, b) => rank(a) - rank(b));
  } else if (by === "type") {
    list.sort((a, b) => typeOrder.indexOf(a.type!) - typeOrder.indexOf(b.type!));
  }
  return list;
}
