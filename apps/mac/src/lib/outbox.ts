import {
  DEFAULT_RETRY_POLICY,
  MAX_ATTACHMENT_BYTES,
  canRetry,
  createOutboxItem,
  markAttemptFailed,
  markSending,
  nextRetryDelayMs,
  slugify,
  toCaptureInsert,
  type OutboxItem,
  type RetryPolicy,
  type TablesInsert,
} from "@cortex/core";
import type { SqlDatabase } from "./tauriBridge.ts";

// Port of apps/android/src/lib/outboxSync.ts for the Mac: bytes live in a BlobStore (SQLite)
// instead of files, and every item remembers which user captured it (offline capture).

/** A file waiting to become an `attachments` row; `id` is the row id, so a resend is idempotent. */
export interface PendingAttachment {
  id: string;
  blob: string;
  name: string;
  mime: string;
  bytes: number;
  uploaded: boolean;
}

export interface LocalCapture extends OutboxItem {
  /** User who made the capture (session or `lastSignedInUserId`); only that user uploads it. */
  owner_id: string | null;
  /** Recorder MIME type for audio, e.g. `audio/mp4`. */
  audio_mime: string | null;
  attachments: PendingAttachment[];
}

export interface NewFile {
  name: string;
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export type NewCapture =
  | { kind: "text"; raw_text: string; owner_id: string | null; attachments?: NewFile[] }
  | { kind: "audio"; audio: NewFile; owner_id: string | null; attachments?: NewFile[] };

export interface OutboxStore {
  list(): Promise<LocalCapture[]>;
  /** Insert or replace by `client_id`. */
  put(item: LocalCapture): Promise<void>;
  remove(clientId: string): Promise<void>;
}

export interface BlobStore {
  put(id: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  read(id: string): Promise<Uint8Array<ArrayBuffer>>;
  remove(id: string): Promise<void>;
}

export type Bucket = "audio" | "files";

export interface SyncRemote {
  /** User with a valid session, or null (signed out, offline with an expired JWT). */
  userId(): Promise<string | null>;
  upload(bucket: Bucket, path: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<void>;
  /** Upsert on `(owner_id, client_id)`; returns `captures.id`. */
  upsertCapture(row: ReturnType<typeof toCaptureInsert>): Promise<string>;
  /** Insert; a duplicate `id` counts as success. */
  insertAttachment(row: TablesInsert<"attachments">): Promise<void>;
}

/** `transient: false` parks the item as failed instead of backing off. */
export class SyncError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
    this.name = "SyncError";
  }
}

export interface SyncDeps {
  store: OutboxStore;
  blobs: BlobStore;
  remote: SyncRemote;
  uuid: () => string;
  now?: () => Date;
  random?: () => number;
  policy?: RetryPolicy;
}

export interface FlushResult {
  synced: number;
  failed: number;
  /** Stopped early on a transient error (usually offline); remaining items wait. */
  interrupted: boolean;
  signedOut: boolean;
  /** Items captured by another user; they wait for that user to sign in. */
  foreign: number;
}

const AUDIO_EXTENSIONS: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/webm": "webm",
};

export function audioExtension(mime: string): string {
  return AUDIO_EXTENSIONS[mime.split(";")[0]?.trim().toLowerCase() ?? ""] ?? "m4a";
}

/** process-capture derives the transcription MIME type from this extension. */
export function audioStoragePath(userId: string, clientId: string, mime: string): string {
  return `${userId}/${clientId}.${audioExtension(mime)}`;
}

/** Storage keys reject many characters (Cyrillic included); the original name stays in `attachments.filename`. */
export function attachmentStoragePath(userId: string, attachmentId: string, filename: string): string {
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  const base = slugify(dot > 0 ? filename.slice(0, dot) : filename);
  return `${userId}/${attachmentId}/${ext ? `${base}.${ext}` : base}`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message } = error as { message: unknown };
    if (typeof message === "string") return message;
  }
  return String(error);
}

/** `process-capture` refuses empty text, so a files-only capture is described by its file names. */
export function captureText(rawText: string, attachments: readonly { name: string }[]): string {
  const text = rawText.trim();
  if (text.length > 0 || attachments.length === 0) return text;
  return `Attachments: ${attachments.map((a) => a.name).join(", ")}`;
}

function isTransient(error: unknown): boolean {
  return !(error instanceof SyncError) || error.transient;
}

/**
 * Milliseconds until the earliest pending retry is due, or null when nothing waits. Backoff
 * itself comes from core `markAttemptFailed` → `nextRetryDelayMs`.
 */
export function nextWakeDelayMs(items: readonly LocalCapture[], now: Date): number | null {
  let earliest: number | null = null;
  for (const item of items) {
    if (item.state !== "pending") continue;
    const due = item.next_attempt_at ? Date.parse(item.next_attempt_at) - now.getTime() : 0;
    earliest = earliest === null ? due : Math.min(earliest, due);
  }
  return earliest === null ? null : Math.max(nextRetryDelayMs(0), earliest);
}

export class OutboxSyncEngine {
  private readonly listeners = new Set<() => void>();
  private running: Promise<FlushResult> | null = null;
  private again = false;
  private force = false;

  constructor(private readonly deps: SyncDeps) {}

  private get policy(): RetryPolicy {
    return this.deps.policy ?? DEFAULT_RETRY_POLICY;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  list(): Promise<LocalCapture[]> {
    return this.deps.store.list();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private async save(item: LocalCapture): Promise<void> {
    await this.deps.store.put(item);
    this.notify();
  }

  /** Works without any session: bytes and the row land locally first. */
  async enqueue(input: NewCapture): Promise<LocalCapture> {
    const files = input.attachments ?? [];
    for (const file of files) {
      if (file.bytes.byteLength === 0) throw new SyncError(`${file.name}: file is empty`, false);
      if (file.bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new SyncError(`${file.name}: larger than 25 MB`, false);
    }
    if (input.kind === "audio" && input.audio.bytes.byteLength === 0) {
      throw new SyncError("Empty recording", false);
    }
    // The server rejects anything bigger; failing here beats a capture stuck as failed forever.
    if (input.kind === "audio" && input.audio.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new SyncError("Recording is larger than 25 MB — record shorter notes", false);
    }
    if (input.kind === "text" && captureText(input.raw_text, files).length === 0) {
      throw new SyncError("Empty capture", false);
    }

    const attachments: PendingAttachment[] = [];
    for (const file of files) {
      const id = this.deps.uuid();
      await this.deps.blobs.put(id, file.bytes);
      attachments.push({ id, blob: id, name: file.name, mime: file.mime || "application/octet-stream", bytes: file.bytes.byteLength, uploaded: false });
    }

    const clientId = this.deps.uuid();
    let base: OutboxItem;
    let audioMime: string | null = null;
    if (input.kind === "audio") {
      const blobId = `audio-${clientId}`;
      await this.deps.blobs.put(blobId, input.audio.bytes);
      audioMime = input.audio.mime;
      base = createOutboxItem({ kind: "audio", source: "mac", local_audio_uri: blobId }, this.now(), clientId);
    } else {
      base = createOutboxItem(
        { kind: "text", source: "mac", raw_text: captureText(input.raw_text, attachments) },
        this.now(),
        clientId,
      );
    }
    const item: LocalCapture = { ...base, owner_id: input.owner_id, audio_mime: audioMime, attachments };
    await this.save(item);
    return item;
  }

  /** Items stuck in `sending` after the app was killed mid-sync go back to the queue. */
  async recover(): Promise<void> {
    for (const item of await this.deps.store.list()) {
      if (item.state === "sending") await this.save({ ...item, state: "pending" });
    }
  }

  /** Only the given account's items: another user's queued captures on this Mac are never touched. */
  async retryFailed(ownerId: string): Promise<void> {
    for (const item of await this.deps.store.list()) {
      if (item.state === "failed" && item.owner_id === ownerId) await this.save({ ...item, state: "pending", attempts: 0, next_attempt_at: null });
    }
  }

  async discardFailed(ownerId: string): Promise<number> {
    let count = 0;
    for (const item of await this.deps.store.list()) {
      if (item.state !== "failed" || item.owner_id !== ownerId) continue;
      await this.deps.store.remove(item.client_id);
      await this.cleanup(item);
      count += 1;
    }
    this.notify();
    return count;
  }

  /** Single flight: a call during a run schedules one more pass instead of a parallel one. */
  flush(options: { force?: boolean } = {}): Promise<FlushResult> {
    if (options.force) this.force = true;
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<FlushResult> {
    const result: FlushResult = { synced: 0, failed: 0, interrupted: false, signedOut: false, foreign: 0 };
    do {
      this.again = false;
      const force = this.force;
      this.force = false;
      let userId: string | null;
      try {
        userId = await this.deps.remote.userId();
      } catch {
        userId = null;
      }
      if (!userId) return { ...result, signedOut: true };

      const now = this.now();
      const all = await this.deps.store.list();
      const mine = all.filter((item) => item.owner_id === null || item.owner_id === userId);
      result.foreign = all.length - mine.length;
      const due = mine
        .filter((item) => (force ? item.state === "pending" : canRetry(item, now, this.policy)))
        .sort((a, b) => a.created_at.localeCompare(b.created_at));

      for (const item of due) {
        const outcome = await this.process(item, userId);
        if (outcome === "synced") result.synced += 1;
        else result.failed += 1;
        if (outcome === "transient") {
          result.interrupted = true;
          return result;
        }
      }
    } while (this.again);
    return result;
  }

  private async process(item: LocalCapture, userId: string): Promise<"synced" | "transient" | "failed"> {
    let current: LocalCapture = { ...item, ...markSending(item) };
    try {
      await this.save(current);

      if (current.kind === "audio" && current.audio_path === null) {
        if (!current.local_audio_uri) throw new SyncError("audio recording is missing", false);
        const mime = current.audio_mime ?? "audio/mp4";
        const path = audioStoragePath(userId, current.client_id, mime);
        const bytes = await this.deps.blobs.read(current.local_audio_uri);
        await this.deps.remote.upload("audio", path, bytes, mime.split(";")[0] ?? mime);
        current = { ...current, audio_path: path };
        await this.save(current);
      }

      const captureId = await this.deps.remote.upsertCapture(toCaptureInsert(current));

      for (const attachment of current.attachments) {
        if (attachment.uploaded) continue;
        const bytes = await this.deps.blobs.read(attachment.blob);
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_ATTACHMENT_BYTES) {
          throw new SyncError(`${attachment.name}: size ${bytes.byteLength} B is outside the 25 MB limit`, false);
        }
        const path = attachmentStoragePath(userId, attachment.id, attachment.name);
        await this.deps.remote.upload("files", path, bytes, attachment.mime);
        await this.deps.remote.insertAttachment({
          id: attachment.id,
          capture_id: captureId,
          storage_path: path,
          filename: attachment.name,
          mime: attachment.mime,
          bytes: bytes.byteLength,
          sha256: await sha256Hex(bytes),
        });
        current = {
          ...current,
          attachments: current.attachments.map((a) => (a.id === attachment.id ? { ...a, uploaded: true } : a)),
        };
        await this.save(current);
      }

      await this.deps.store.remove(current.client_id);
      this.notify();
      await this.cleanup(current);
      return "synced";
    } catch (error) {
      const message = errorMessage(error);
      if (isTransient(error)) {
        const failed = markAttemptFailed(current, message, this.now(), this.policy, this.deps.random?.() ?? 0);
        await this.save({ ...current, ...failed });
        return failed.state === "failed" ? "failed" : "transient";
      }
      await this.save({ ...current, state: "failed", attempts: current.attempts + 1, last_error: message, next_attempt_at: null });
      return "failed";
    }
  }

  private async cleanup(item: LocalCapture): Promise<void> {
    for (const id of [item.local_audio_uri, ...item.attachments.map((a) => a.blob)]) {
      if (!id) continue;
      try {
        await this.deps.blobs.remove(id);
      } catch {
        // A leftover blob is harmless; the capture is already on the server.
      }
    }
  }
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------

export function memoryOutboxStore(): OutboxStore & { items: Map<string, LocalCapture> } {
  const items = new Map<string, LocalCapture>();
  return {
    items,
    list: async () => [...items.values()].map((item) => structuredClone(item)),
    put: async (item) => void items.set(item.client_id, structuredClone(item)),
    remove: async (clientId) => void items.delete(clientId),
  };
}

export function memoryBlobStore(): BlobStore & { blobs: Map<string, Uint8Array<ArrayBuffer>> } {
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>();
  return {
    blobs,
    put: async (id, bytes) => void blobs.set(id, bytes.slice()),
    async read(id) {
      const bytes = blobs.get(id);
      if (!bytes) throw new SyncError("local file is missing", false);
      return bytes.slice();
    },
    remove: async (id) => void blobs.delete(id),
  };
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export const OUTBOX_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS outbox_captures (
    client_id TEXT PRIMARY KEY NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  // shortcut: bytes as base64 TEXT (~33% overhead, 25 MB cap keeps it bounded); move to app-data files via tauri-plugin-fs if large media becomes common.
  `CREATE TABLE IF NOT EXISTS outbox_blobs (
    id TEXT PRIMARY KEY NOT NULL,
    data TEXT NOT NULL
  )`,
];

/** Rows hold the whole LocalCapture as JSON; `state`/`created_at` are copied out for inspection. */
export async function sqliteOutbox(db: SqlDatabase): Promise<{ store: OutboxStore; blobs: BlobStore }> {
  for (const statement of OUTBOX_SCHEMA) await db.execute(statement);
  const store: OutboxStore = {
    async list() {
      const rows = await db.select<{ data: string }[]>("SELECT data FROM outbox_captures ORDER BY created_at");
      return rows.flatMap((row) => {
        try {
          return [JSON.parse(row.data) as LocalCapture];
        } catch {
          return [];
        }
      });
    },
    async put(item) {
      await db.execute(
        "INSERT OR REPLACE INTO outbox_captures (client_id, state, created_at, data) VALUES ($1, $2, $3, $4)",
        [item.client_id, item.state, item.created_at, JSON.stringify(item)],
      );
    },
    async remove(clientId) {
      await db.execute("DELETE FROM outbox_captures WHERE client_id = $1", [clientId]);
    },
  };
  const blobs: BlobStore = {
    async put(id, bytes) {
      await db.execute("INSERT OR REPLACE INTO outbox_blobs (id, data) VALUES ($1, $2)", [id, toBase64(bytes)]);
    },
    async read(id) {
      const rows = await db.select<{ data: string }[]>("SELECT data FROM outbox_blobs WHERE id = $1", [id]);
      const row = rows[0];
      if (!row) throw new SyncError("local file is missing", false);
      return fromBase64(row.data);
    },
    async remove(id) {
      await db.execute("DELETE FROM outbox_blobs WHERE id = $1", [id]);
    },
  };
  return { store, blobs };
}
