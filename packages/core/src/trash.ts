import { TRASH_RETENTION_DAYS } from "./constants.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days until a trashed note is purged, rounded up; 0 once it is due. */
export function trashDaysLeft(deletedAt: string | Date, now: Date = new Date()): number {
  const purgeAt = new Date(deletedAt).getTime() + TRASH_RETENTION_DAYS * DAY_MS;
  return Math.max(0, Math.ceil((purgeAt - now.getTime()) / DAY_MS));
}
