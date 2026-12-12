/** Hard cap for a note body (~1.5k tokens); mirrored by a CHECK constraint in 0001_init.sql. */
export const MAX_NOTE_BYTES = 6000;
/** Default budget for packed context handed to agents (Tabula-style index). */
export const MAX_INDEX_BYTES = 10000;
/** App-level summary limit; the database allows 200 chars as a soft margin. */
export const MAX_SUMMARY_CHARS = 160;
/** 25 MB; mirrored by the `files` bucket limit and attachments.bytes CHECK. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const SHARED_PROJECT_KEY = "_shared";
export const UNASSIGNED_PROJECT_LABEL = "unassigned";
export const EMBEDDING_DIMENSIONS = 768;
export const MAX_CAPTURE_RETRIES = 3;
/** Trashed notes are purged this many days after `deleted_at`; mirrored by cortex_purge_trash() in 0008. */
export const TRASH_RETENTION_DAYS = 30;
