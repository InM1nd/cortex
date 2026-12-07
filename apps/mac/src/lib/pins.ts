import { useSyncExternalStore } from "react";
import { defaultStore, type KeyValueStore } from "./storage.ts";

/** Notes pinned to the top of the list, on this Mac (cleared with the account data on sign-out). */
const KEY = "cortex.notes.pinned";
const listeners = new Set<() => void>();
let cache: { raw: string | null; ids: readonly string[] } = { raw: null, ids: [] };

export function pinnedIds(store: KeyValueStore = defaultStore()): readonly string[] {
  const raw = store.getItem(KEY);
  if (raw === cache.raw) return cache.ids;
  let ids: string[] = [];
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(parsed)) ids = parsed.filter((v): v is string => typeof v === "string");
  } catch {
    // Corrupt value: treat as nothing pinned.
  }
  cache = { raw, ids };
  return ids;
}

export function setPinned(id: string, pinned: boolean, store: KeyValueStore = defaultStore()): void {
  const current = pinnedIds(store).filter((v) => v !== id);
  store.setItem(KEY, JSON.stringify(pinned ? [id, ...current] : current));
  for (const listener of listeners) listener();
}

export function usePinnedIds(): readonly string[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => pinnedIds(),
  );
}

/** Ids from `anchor` to `target` inclusive, in list order (either direction). Unknown anchor → just the target. */
export function rangeBetween(order: readonly string[], anchor: string | null, target: string): string[] {
  const a = anchor === null ? -1 : order.indexOf(anchor);
  const b = order.indexOf(target);
  if (b === -1) return [];
  if (a === -1) return [target];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}
