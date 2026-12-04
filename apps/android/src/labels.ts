import type { CaptureStatus, NoteType, PromotionStatus } from "@cortex/core";
import { colors } from "./theme";

export const captureStatusLabel: Record<CaptureStatus, { text: string; color: string }> = {
  queued: { text: "В очереди", color: colors.textMuted },
  transcribing: { text: "Транскрибация", color: colors.accent },
  triaging: { text: "Анализ LLM", color: colors.accent },
  proposed: { text: "Готово", color: colors.success },
  accepted: { text: "Принято", color: colors.success },
  discarded: { text: "Отклонено", color: colors.textFaint },
  failed: { text: "Ошибка", color: colors.danger },
};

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

export const promotionLabel: Record<PromotionStatus, { text: string; color: string }> = {
  pending: { text: "На доску: ждёт", color: colors.warning },
  claimed: { text: "На доску: взято", color: colors.accent },
  created: { text: "На доске", color: colors.success },
  failed: { text: "На доску: ошибка", color: colors.danger },
};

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
