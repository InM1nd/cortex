import { useSyncExternalStore } from "react";
import { defaultStore, type KeyValueStore } from "./storage.ts";

/**
 * Unsaved note edits, kept on this Mac until you save or discard them. Switching notes,
 * views or even quitting never loses typing; the editor restores the draft on return.
 */
export interface NoteDraft {
  fields: { title: string; summary: string; type: string; project_key: string | null; tagText: string; body_md: string };
  /** Note version the draft was started from; a newer server version means someone else edited it. */
  baseVersion: number;
  savedAt: string;
}

const PREFIX = "cortex.draft.";
const listeners = new Set<() => void>();
let snapshot: { key: string; ids: ReadonlySet<string> } | null = null;

function notify(): void {
  snapshot = null;
  for (const listener of listeners) listener();
}

function isDraft(value: unknown): value is NoteDraft {
  if (typeof value !== "object" || value === null) return false;
  const draft = value as Partial<NoteDraft>;
  const f = draft.fields;
  return (
    typeof draft.baseVersion === "number" &&
    typeof draft.savedAt === "string" &&
    typeof f === "object" &&
    f !== null &&
    typeof f.title === "string" &&
    typeof f.summary === "string" &&
    typeof f.type === "string" &&
    (f.project_key === null || typeof f.project_key === "string") &&
    typeof f.tagText === "string" &&
    typeof f.body_md === "string"
  );
}

export function loadDraft(noteId: string, store: KeyValueStore = defaultStore()): NoteDraft | null {
  try {
    const parsed: unknown = JSON.parse(store.getItem(PREFIX + noteId) ?? "null");
    return isDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveDraft(noteId: string, draft: NoteDraft, store: KeyValueStore = defaultStore()): void {
  const had = store.getItem(PREFIX + noteId) !== null;
  try {
    store.setItem(PREFIX + noteId, JSON.stringify(draft));
  } catch {
    return; // Storage full or blocked: the editor still holds the text.
  }
  if (!had) notify();
}

export function clearDraft(noteId: string, store: KeyValueStore = defaultStore()): void {
  if (store.getItem(PREFIX + noteId) === null) return;
  store.removeItem(PREFIX + noteId);
  notify();
}

/** Ids of notes with a draft. Only `localStorage` can be enumerated; the memory fallback reports none. */
export function draftIds(store: KeyValueStore = defaultStore()): Set<string> {
  const ids = new Set<string>();
  if (typeof localStorage === "undefined" || store !== localStorage) return ids;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(PREFIX)) ids.add(key.slice(PREFIX.length));
  }
  return ids;
}

/** Drop every draft (sign-out: drafts belong to the account that wrote them). */
export function clearAllDrafts(): void {
  for (const id of draftIds()) defaultStore().removeItem(PREFIX + id);
  notify();
}

export function useDraftIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => {
      const ids = draftIds();
      const key = [...ids].sort().join(",");
      if (snapshot?.key !== key) snapshot = { key, ids };
      return snapshot.ids;
    },
  );
}
