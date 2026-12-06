import type { AttachmentStatus, CaptureSource, CaptureStatus, LinkKind, NoteType, PromotionStatus } from "@cortex/core";
import { colors } from "./theme";

export const captureStatusLabel: Record<CaptureStatus, { text: string; color: string }> = {
  queued: { text: "Queued", color: colors.textMuted },
  transcribing: { text: "Transcribing", color: colors.warning },
  triaging: { text: "Triaging", color: colors.warning },
  proposed: { text: "Ready for review", color: colors.success },
  accepted: { text: "Accepted", color: colors.success },
  discarded: { text: "Discarded", color: colors.textFaint },
  failed: { text: "Failed", color: colors.danger },
};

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

export const promotionLabel: Record<PromotionStatus, { text: string; color: string }> = {
  pending: { text: "Board: pending", color: colors.warning },
  claimed: { text: "Board: claimed", color: colors.textSoft },
  created: { text: "On board", color: colors.success },
  failed: { text: "Board: failed", color: colors.danger },
};

export function projectLabel(key: string | null): string {
  if (key === null) return "No project";
  if (key === "_shared") return "Shared";
  return key.split("/").pop() ?? key;
}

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

/** Stable muted project hues (same order and hash as the Mac app). */
export const PROJECT_COLORS = ["#73B0EE", "#66C093", "#C6A853", "#B59BE6", "#3EBFC6", "#94B96D", "#D98FC1", "#DE9A60"] as const;

export function projectColor(key: string | null): string {
  if (key === null) return "#717171";
  if (key === "_shared") return "#BEBEBE";
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PROJECT_COLORS[hash % PROJECT_COLORS.length] ?? PROJECT_COLORS[0];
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

export const sourceLabel: Record<CaptureSource, string> = {
  android: "Android",
  mac: "Mac",
  mcp: "Agent",
  share: "Share",
  tandem: "Tandem",
};

export const linkKindLabel: Record<LinkKind, string> = {
  relates: "relates to",
  derived_from: "derived from",
  duplicates: "duplicates",
  implements: "implements",
  supersedes: "supersedes",
};

/** Section label for a link as seen from this note ("out": this note -> other). */
export function linkGroupLabel(kind: string, direction: "out" | "in"): string {
  const label = linkKindLabel[kind as LinkKind] ?? kind;
  if (direction === "out") return label;
  switch (kind) {
    case "derived_from":
      return "source of";
    case "duplicates":
      return "duplicated by";
    case "implements":
      return "implemented by";
    case "supersedes":
      return "superseded by";
    default:
      return label;
  }
}

export const attachmentStatusLabel: Record<AttachmentStatus, { text: string; color: string }> = {
  queued: { text: "queued", color: colors.textMuted },
  processing: { text: "processing", color: colors.warning },
  ready: { text: "ready", color: colors.success },
  failed: { text: "failed", color: colors.danger },
};

/** `plural(2, "capture")` -> "2 captures". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
