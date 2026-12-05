import type { CaptureStatus, OutboxState } from "@cortex/core";

/** Captures the Inbox shows: still in the pipeline, ready for review, or failed. */
export const OPEN_CAPTURE_STATUSES: CaptureStatus[] = ["queued", "transcribing", "triaging", "proposed", "failed"];

/** Realtime bursts within this window coalesce into one reload (matches the Mac workspace). */
export const REALTIME_DEBOUNCE_MS = 400;

export function countProposed(captures: readonly { status: CaptureStatus }[]): number {
  return captures.filter((capture) => capture.status === "proposed").length;
}

/** True while the outbox engine is uploading at least one capture. */
export function isSyncing(outbox: readonly { state: OutboxState }[]): boolean {
  return outbox.some((item) => item.state === "sending");
}

/** Inserts or replaces a project, keeping the list sorted by key. */
export function upsertProject<T extends { key: string }>(list: readonly T[], project: T): T[] {
  return [...list.filter((p) => p.key !== project.key), project].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Keeps in-progress edits only for captures that are still `proposed`; drops the rest.
 * Returns the same object when nothing changed so React skips the re-render.
 */
export function pruneDrafts<T>(
  drafts: Readonly<Record<string, T>>,
  captures: readonly { id: string; status: CaptureStatus }[],
): Record<string, T> {
  const proposed = new Set(captures.filter((c) => c.status === "proposed").map((c) => c.id));
  const kept = Object.entries(drafts).filter(([id]) => proposed.has(id));
  return kept.length === Object.keys(drafts).length ? (drafts as Record<string, T>) : Object.fromEntries(kept);
}

/** Per-key trailing debounce: each `schedule` for a key restarts its timer. */
export function createDebouncer(delayMs: number) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  return {
    schedule(key: string, fn: () => void) {
      clearTimeout(timers.get(key));
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key);
          fn();
        }, delayMs),
      );
    },
    cancel() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
