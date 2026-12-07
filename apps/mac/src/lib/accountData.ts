import { clearAllDrafts } from "./drafts.ts";
import { PROJECT_STYLE_KEY, resetProjectStyles } from "./projectStyle.ts";
import { defaultStore, type KeyValueStore } from "./storage.ts";

/** Account-owned data cached on this Mac (note titles/summaries, pins, project icons). UI preferences are not listed. */
export const ACCOUNT_CACHE_KEYS = ["cortex.noteIndex", "cortex.notes.pinned", PROJECT_STYLE_KEY] as const;

/** Run on sign-out and when a different account signs in, so nothing leaks between accounts on one Mac. */
export function clearAccountData(store: KeyValueStore = defaultStore()): void {
  for (const key of ACCOUNT_CACHE_KEYS) store.removeItem(key);
  clearAllDrafts();
  resetProjectStyles();
}
