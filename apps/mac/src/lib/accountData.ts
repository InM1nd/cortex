import { clearAllDrafts } from "./drafts.ts";
import { PROJECT_STYLE_KEY, resetProjectStyles } from "./projectStyle.ts";
import { CAPTURES_CACHE_KEY, REVIEW_QUEUE_KEY } from "./reviewQueue.ts";
import { defaultStore, type KeyValueStore } from "./storage.ts";
import { TRANSCRIBE_ROUTE_KEY } from "./transcribe.ts";

/**
 * Account-owned data cached on this Mac (note titles/summaries, pins, project icons, the review list, review
 * decisions still waiting for the server, the dictation proxy route). UI preferences are not listed.
 */
export const ACCOUNT_CACHE_KEYS = [
  "cortex.noteIndex",
  "cortex.notes.pinned",
  PROJECT_STYLE_KEY,
  REVIEW_QUEUE_KEY,
  CAPTURES_CACHE_KEY,
  TRANSCRIBE_ROUTE_KEY,
] as const;

/** Run on sign-out and when a different account signs in, so nothing leaks between accounts on one Mac. */
export function clearAccountData(store: KeyValueStore = defaultStore()): void {
  for (const key of ACCOUNT_CACHE_KEYS) store.removeItem(key);
  clearAllDrafts();
  resetProjectStyles();
}
