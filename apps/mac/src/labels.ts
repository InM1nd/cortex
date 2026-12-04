import type { CaptureStatus, NoteType, PromotionStatus, TriageEffort } from "@cortex/core";

// Same Russian copy as apps/android/src/labels.ts; colors map to CSS tokens.
export const captureStatusLabel: Record<CaptureStatus, { text: string; tone: Tone }> = {
  queued: { text: "В очереди", tone: "muted" },
  transcribing: { text: "Транскрибация", tone: "accent" },
  triaging: { text: "Анализ LLM", tone: "accent" },
  proposed: { text: "Готово", tone: "success" },
  accepted: { text: "Принято", tone: "success" },
  discarded: { text: "Отклонено", tone: "faint" },
  failed: { text: "Ошибка", tone: "danger" },
};

export type Tone = "muted" | "faint" | "accent" | "success" | "warning" | "danger";

export const noteTypeLabel: Record<NoteType, string> = {
  idea: "Идея",
  task: "Задача",
  note: "Заметка",
  research: "Исследование",
  solution: "Решение",
  pattern: "Паттерн",
  rule: "Правило",
  snippet: "Сниппет",
  decision: "Решение (ADR)",
  template: "Шаблон",
  resource: "Ресурс",
  project: "Проект",
};

export const promotionLabel: Record<PromotionStatus, { text: string; tone: Tone }> = {
  pending: { text: "На доску: ждёт", tone: "warning" },
  claimed: { text: "На доску: взято", tone: "accent" },
  created: { text: "На доске", tone: "success" },
  failed: { text: "На доску: ошибка", tone: "danger" },
};

export const effortLabel: Record<TriageEffort, string> = { low: "Низкое", medium: "Среднее", high: "Высокое" };

export const MODEL_PRESETS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gemini-2.5-flash", "gpt-5-mini"] as const;

export const RETENTION = [
  { days: 7, label: "7 дн" },
  { days: 14, label: "14 дн" },
  { days: 30, label: "30 дн" },
  { days: 90, label: "90 дн" },
  { days: 3650, label: "Не удалять" },
] as const;

export function projectLabel(key: string | null): string {
  if (key === null) return "Без проекта";
  if (key === "_shared") return "Общее";
  return key.split("/").pop() ?? key;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

export function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
