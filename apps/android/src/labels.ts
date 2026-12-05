import type { CaptureStatus, NoteType, PromotionStatus } from "@cortex/core";
import { colors } from "./theme";

export const captureStatusLabel: Record<CaptureStatus, { text: string; color: string }> = {
  queued: { text: "Queued", color: colors.textMuted },
  transcribing: { text: "Transcribing", color: colors.accent },
  triaging: { text: "Triaging", color: colors.accent },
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
  claimed: { text: "Board: claimed", color: colors.accent },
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
