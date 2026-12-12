import * as SQLite from "expo-sqlite";
import { SHARED_PROJECT_KEY } from "@cortex/core";
import type { ReviewJob, ReviewQueueStore } from "@cortex/core";
import type { ProposalDraft } from "./accept";
import { captureToRow, rowToCapture, type OutboxRow, type OutboxStore } from "./outboxSync";
import type { AccountCache } from "./account";
import { FEED_LIMIT, matchesLifecycle, type CaptureRow, type FeedFilter, type FeedNote, type NoteDetail, type ProjectRow } from "./notes";

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS outbox_captures (
  client_id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'audio')),
  source TEXT NOT NULL CHECK (source IN ('android', 'share')),
  raw_text TEXT,
  local_audio_uri TEXT,
  audio_path TEXT,
  local_attachment_uris TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'syncing', 'failed')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  user_id TEXT
);
CREATE TABLE IF NOT EXISTS cached_notes (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  project_key TEXT,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  body_md TEXT,
  tags TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  card TEXT NOT NULL,
  detail TEXT,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS cached_notes_user_updated_idx ON cached_notes (user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS cached_projects (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS review_queue (
  user_id TEXT NOT NULL,
  capture_id TEXT NOT NULL,
  job TEXT NOT NULL,
  PRIMARY KEY (user_id, capture_id)
);
CREATE TABLE IF NOT EXISTS cached_captures (
  user_id TEXT PRIMARY KEY NOT NULL,
  data TEXT NOT NULL
);
`;

/**
 * v2 scopes the caches and the outbox to a user. Caches are disposable and are rebuilt with a
 * user_id; outbox rows keep their data and get user_id = NULL (sent by the next signed-in user).
 */
const SCHEMA_VERSION = 2;
const MIGRATE_V2 = `
DROP TABLE IF EXISTS cached_notes;
DROP TABLE IF EXISTS cached_projects;
`;

const CACHE_LIMIT = FEED_LIMIT;

let opened: Promise<SQLite.SQLiteDatabase> | null = null;

export function getDb(): Promise<SQLite.SQLiteDatabase> {
  opened ??= SQLite.openDatabaseAsync("cortex.db").then(async (db) => {
    const version = (await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version"))?.user_version ?? 0;
    if (version < SCHEMA_VERSION) {
      await db.execAsync(MIGRATE_V2);
      const outbox = await db.getAllAsync<{ name: string }>("PRAGMA table_info(outbox_captures)");
      if (outbox.length > 0 && !outbox.some((column) => column.name === "user_id")) {
        await db.execAsync("ALTER TABLE outbox_captures ADD COLUMN user_id TEXT");
      }
    }
    await db.execAsync(SCHEMA);
    await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    return db;
  });
  return opened;
}

/** Every cache read/write is scoped to this user; null (signed out) reads nothing and writes nothing. */
let cacheUser: string | null = null;

export const accountCache: AccountCache = {
  setUser(userId) {
    cacheUser = userId;
  },
  async wipe() {
    const db = await getDb();
    await db.execAsync(
      "DELETE FROM cached_notes; DELETE FROM cached_projects; DELETE FROM review_queue; DELETE FROM cached_captures;",
    );
  },
};

export const sqliteOutboxStore: OutboxStore = {
  async list() {
    const db = await getDb();
    const rows = await db.getAllAsync<OutboxRow>("SELECT * FROM outbox_captures ORDER BY created_at");
    return rows.map(rowToCapture);
  },
  async put(item) {
    const db = await getDb();
    const row = captureToRow(item);
    await db.runAsync(
      `INSERT OR REPLACE INTO outbox_captures
        (client_id, kind, source, raw_text, local_audio_uri, audio_path, local_attachment_uris,
         status, retry_count, next_retry_at, last_error, created_at, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.client_id,
      row.kind,
      row.source,
      row.raw_text,
      row.local_audio_uri,
      row.audio_path,
      row.local_attachment_uris,
      row.status,
      row.retry_count,
      row.next_retry_at,
      row.last_error,
      row.created_at,
      row.user_id,
    );
  },
  async remove(clientId) {
    const db = await getDb();
    await db.runAsync("DELETE FROM outbox_captures WHERE client_id = ?", clientId);
  },
};

const UPSERT_NOTE = `
INSERT INTO cached_notes (user_id, id, project_key, type, status, title, summary, body_md, tags, updated_at, card, detail)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (user_id, id) DO UPDATE SET
  project_key = excluded.project_key, type = excluded.type, status = excluded.status,
  title = excluded.title, summary = excluded.summary, tags = excluded.tags,
  updated_at = excluded.updated_at, card = excluded.card,
  body_md = COALESCE(excluded.body_md, cached_notes.body_md),
  detail = COALESCE(excluded.detail, cached_notes.detail)`;

export async function cacheFeedNotes(notes: readonly FeedNote[]): Promise<void> {
  const user = cacheUser;
  if (notes.length === 0 || !user) return;
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    for (const note of notes) {
      await db.runAsync(
        UPSERT_NOTE,
        user,
        note.id,
        note.project_key,
        note.type,
        note.status,
        note.title,
        note.summary,
        null,
        note.tags.join(" "),
        note.updated_at,
        JSON.stringify(note),
        null,
      );
    }
    await db.runAsync(
      `DELETE FROM cached_notes WHERE user_id = ?
         AND id NOT IN (SELECT id FROM cached_notes WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?)`,
      user,
      user,
      CACHE_LIMIT,
    );
  });
}

export async function cacheNoteDetail(detail: NoteDetail): Promise<void> {
  const { note } = detail;
  const user = cacheUser;
  if (!user) return;
  const db = await getDb();
  const existing = await db.getFirstAsync<{ card: string }>(
    "SELECT card FROM cached_notes WHERE user_id = ? AND id = ?",
    user,
    note.id,
  );
  const previous = existing ? (JSON.parse(existing.card) as FeedNote) : null;
  const card: FeedNote = {
    id: note.id,
    project_key: note.project_key,
    slug: note.slug,
    type: note.type,
    title: note.title,
    summary: note.summary,
    status: note.status,
    reuse_status: note.reuse_status,
    stale: note.stale,
    token_estimate: note.token_estimate,
    tags: note.tags,
    updated_at: note.updated_at,
    attachment_count: detail.attachments.length,
    promotion: previous?.promotion ?? null,
    origin_repo: previous?.origin_repo ?? null,
  };
  await db.runAsync(
    UPSERT_NOTE,
    user,
    note.id,
    note.project_key,
    note.type,
    note.status,
    note.title,
    note.summary,
    note.body_md,
    note.tags.join(" "),
    note.updated_at,
    JSON.stringify(card),
    JSON.stringify(detail),
  );
}

/** Drops notes that left the list for good (moved to Trash or deleted). */
export async function uncacheNotes(ids: readonly string[]): Promise<void> {
  const user = cacheUser;
  if (ids.length === 0 || !user) return;
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    for (const id of ids) await db.runAsync("DELETE FROM cached_notes WHERE user_id = ? AND id = ?", user, id);
  });
}

export async function getCachedNote(id: string): Promise<NoteDetail | null> {
  const user = cacheUser;
  if (!user) return null;
  const db = await getDb();
  const row = await db.getFirstAsync<{ detail: string | null }>(
    "SELECT detail FROM cached_notes WHERE user_id = ? AND id = ?",
    user,
    id,
  );
  return row?.detail ? (JSON.parse(row.detail) as NoteDetail) : null;
}

/** Offline fallback for the Feed: plain LIKE over the cached text. */
export async function searchCachedNotes(filter: FeedFilter): Promise<FeedNote[]> {
  const user = cacheUser;
  if (!user) return [];
  const db = await getDb();
  const where: string[] = ["user_id = ?"];
  const args: (string | number | null)[] = [user];
  if (!filter.includeArchived) where.push("status <> 'archived'");
  // Lifecycle lenses: coarse status filter here, exact match (reuse_status, tags) on the parsed cards below.
  if (filter.lifecycle === "done" || filter.lifecycle === "review") where.push("status = 'done'");
  else if (!filter.lifecycle) where.push("status <> 'done'");
  if (filter.project !== null) {
    // Like fetchFeed: a project also brings the Shared notes harvested from its repo.
    where.push("(project_key = ? OR (project_key = ? AND json_extract(card, '$.origin_repo') = ?))");
    args.push(filter.project, SHARED_PROJECT_KEY, filter.project);
  }
  if (filter.type !== null) {
    where.push("type = ?");
    args.push(filter.type);
  }
  for (const word of filter.query.trim().split(/\s+/).filter(Boolean)) {
    where.push("(title LIKE ? OR summary LIKE ? OR body_md LIKE ? OR tags LIKE ?)");
    const like = `%${word.replace(/[%_]/g, "")}%`;
    args.push(like, like, like, like);
  }
  const sql = `SELECT card FROM cached_notes WHERE ${where.join(" AND ")}
    ORDER BY updated_at DESC LIMIT ${FEED_LIMIT}`;
  const rows = await db.getAllAsync<{ card: string }>(sql, args);
  return rows.map((row) => JSON.parse(row.card) as FeedNote).filter((card) => matchesLifecycle(card, filter.lifecycle));
}

export async function cacheProjects(projects: readonly ProjectRow[]): Promise<void> {
  const user = cacheUser;
  if (!user) return;
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync("DELETE FROM cached_projects WHERE user_id = ?", user);
    for (const project of projects) {
      await db.runAsync(
        "INSERT INTO cached_projects (user_id, key, title, data) VALUES (?, ?, ?, ?)",
        user,
        project.key,
        project.title,
        JSON.stringify(project),
      );
    }
  });
}

export async function getCachedProjects(): Promise<ProjectRow[]> {
  const user = cacheUser;
  if (!user) return [];
  const db = await getDb();
  const rows = await db.getAllAsync<{ data: string }>("SELECT data FROM cached_projects WHERE user_id = ? ORDER BY key", user);
  return rows.map((row) => JSON.parse(row.data) as ProjectRow);
}

/** Review decisions waiting for the server (the home PC may be off), per user. */
export const sqliteReviewStore: ReviewQueueStore<ProposalDraft> = {
  async list() {
    const user = cacheUser;
    if (!user) return [];
    const db = await getDb();
    const rows = await db.getAllAsync<{ job: string }>("SELECT job FROM review_queue WHERE user_id = ?", user);
    return rows.map((row) => JSON.parse(row.job) as ReviewJob<ProposalDraft>);
  },
  async put(job) {
    const user = cacheUser;
    if (!user) throw new Error("Sign in to save this decision");
    const db = await getDb();
    await db.runAsync(
      "INSERT OR REPLACE INTO review_queue (user_id, capture_id, job) VALUES (?, ?, ?)",
      user,
      job.captureId,
      JSON.stringify(job),
    );
  },
  async remove(captureId) {
    const user = cacheUser;
    if (!user) return;
    const db = await getDb();
    await db.runAsync("DELETE FROM review_queue WHERE user_id = ? AND capture_id = ?", user, captureId);
  },
};

/** The last loaded open captures, so Review still lists them after a restart while the server is off. */
export async function cacheCaptures(rows: readonly CaptureRow[]): Promise<void> {
  const user = cacheUser;
  if (!user) return;
  const db = await getDb();
  await db.runAsync("INSERT OR REPLACE INTO cached_captures (user_id, data) VALUES (?, ?)", user, JSON.stringify(rows));
}

export async function getCachedCaptures(): Promise<CaptureRow[]> {
  const user = cacheUser;
  if (!user) return [];
  const db = await getDb();
  const row = await db.getFirstAsync<{ data: string }>("SELECT data FROM cached_captures WHERE user_id = ?", user);
  return row ? (JSON.parse(row.data) as CaptureRow[]) : [];
}
