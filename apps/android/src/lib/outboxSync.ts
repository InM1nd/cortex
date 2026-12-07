import {
  DEFAULT_RETRY_POLICY,
  MAX_ATTACHMENT_BYTES,
  canRetry,
  createOutboxItem,
  markAttemptFailed,
  markSending,
  slugify,
  toCaptureInsert,
  type CaptureSource,
  type OutboxItem,
  type RetryPolicy,
  type TablesInsert,
} from "@cortex/core";

/** A file waiting to become an `attachments` row; `id` is the row id, so a resend is idempotent. */
export interface PendingAttachment {
  id: string;
  uri: string;
  name: string;
  mime: string;
  bytes: number;
  /** Storage object uploaded and row inserted. */
  uploaded: boolean;
}

export interface LocalCapture extends OutboxItem {
  attachments: PendingAttachment[];
  /** User the capture was made for; only that user's session ever uploads it (null: legacy row). */
  owner_id: string | null;
}

export interface NewAttachment {
  uri: string;
  name: string;
  mime: string;
  bytes: number;
}

export type NewCapture =
  | { kind: "text"; source: CaptureSource; raw_text: string; attachments?: NewAttachment[] }
  | { kind: "audio"; source: CaptureSource; local_audio_uri: string; attachments?: NewAttachment[] };

export interface OutboxStore {
  list(): Promise<LocalCapture[]>;
  /** Insert or replace by `client_id`. */
  put(item: LocalCapture): Promise<void>;
  remove(clientId: string): Promise<void>;
}

export type Bucket = "audio" | "files";

export interface SyncRemote {
  /** Signed-in user id, or null when there is no session. */
  userId(): Promise<string | null>;
  /** Upsert into a storage bucket. */
  upload(bucket: Bucket, path: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<void>;
  /** Upsert on `(owner_id, client_id)`; returns `captures.id`. */
  upsertCapture(row: ReturnType<typeof toCaptureInsert>): Promise<string>;
  /** Insert; a duplicate `id` counts as success. */
  insertAttachment(row: TablesInsert<"attachments">): Promise<void>;
}

export interface LocalFiles {
  read(uri: string): Promise<Uint8Array<ArrayBuffer>>;
  sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string>;
  /** Best effort; only deletes files the app owns. */
  remove(uri: string): Promise<void>;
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
  remote: SyncRemote;
  files: LocalFiles;
  uuid: () => string;
  now?: () => Date;
  random?: () => number;
  policy?: RetryPolicy;
  /** Owner for new captures: the signed-in or last signed-in user. */
  owner?: () => string | null;
}

export interface FlushResult {
  synced: number;
  failed: number;
  /** Stopped early on a transient error (usually offline); remaining items wait. */
  interrupted: boolean;
  signedOut: boolean;
  /** Items queued by another account; they wait for that account to sign in again. */
  foreign: number;
}

export const AUDIO_CONTENT_TYPE = "audio/mp4";

export function audioStoragePath(userId: string, clientId: string): string {
  return `${userId}/${clientId}.m4a`;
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

function isTransient(error: unknown): boolean {
  return !(error instanceof SyncError) || error.transient;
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

  async enqueue(input: NewCapture): Promise<LocalCapture> {
    const attachments = (input.attachments ?? []).map((file): PendingAttachment => {
      if (file.bytes > MAX_ATTACHMENT_BYTES) {
        throw new SyncError(`${file.name}: larger than 25 MB`, false);
      }
      return { ...file, id: this.deps.uuid(), uploaded: false };
    });
    const base =
      input.kind === "audio"
        ? createOutboxItem(
            { kind: "audio", source: input.source, local_audio_uri: input.local_audio_uri },
            this.now(),
            this.deps.uuid(),
          )
        : createOutboxItem(
            { kind: "text", source: input.source, raw_text: captureText(input.raw_text, attachments) },
            this.now(),
            this.deps.uuid(),
          );
    const item: LocalCapture = { ...base, attachments, owner_id: this.deps.owner?.() ?? null };
    await this.save(item);
    return item;
  }

  /** Items stuck in `sending` after the app was killed mid-sync go back to the queue. */
  async recover(): Promise<void> {
    for (const item of await this.deps.store.list()) {
      if (item.state === "sending") await this.save({ ...item, state: "pending" });
    }
  }

  async retryFailed(): Promise<void> {
    for (const item of await this.deps.store.list()) {
      if (item.state === "failed") {
        await this.save({ ...item, state: "pending", attempts: 0, next_attempt_at: null });
      }
    }
  }

  async discardFailed(): Promise<number> {
    let count = 0;
    for (const item of await this.deps.store.list()) {
      if (item.state !== "failed") continue;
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
      const userId = await this.deps.remote.userId();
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
    // A legacy row without an owner is adopted by the account that sends it.
    let current: LocalCapture = { ...markSending(item), attachments: item.attachments, owner_id: userId };
    try {
      await this.save(current);

      if (current.kind === "audio" && current.audio_path === null) {
        if (!current.local_audio_uri) throw new SyncError("audio file is missing", false);
        const path = audioStoragePath(userId, current.client_id);
        const bytes = await this.deps.files.read(current.local_audio_uri);
        await this.deps.remote.upload("audio", path, bytes, AUDIO_CONTENT_TYPE);
        current = { ...current, audio_path: path };
        await this.save(current);
      }

      const captureId = await this.deps.remote.upsertCapture(toCaptureInsert(current));

      for (const attachment of current.attachments) {
        if (attachment.uploaded) continue;
        const bytes = await this.deps.files.read(attachment.uri);
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_ATTACHMENT_BYTES) {
          throw new SyncError(`${attachment.name}: size ${bytes.byteLength} B is outside the 25 MB limit`, false);
        }
        const sha256 = await this.deps.files.sha256(bytes);
        const path = attachmentStoragePath(userId, attachment.id, attachment.name);
        await this.deps.remote.upload("files", path, bytes, attachment.mime);
        await this.deps.remote.insertAttachment({
          id: attachment.id,
          capture_id: captureId,
          storage_path: path,
          filename: attachment.name,
          mime: attachment.mime,
          bytes: bytes.byteLength,
          sha256,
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
        await this.save({ ...failed, attachments: current.attachments, owner_id: current.owner_id });
        return failed.state === "failed" ? "failed" : "transient";
      }
      await this.save({
        ...current,
        state: "failed",
        attempts: current.attempts + 1,
        last_error: message,
        next_attempt_at: null,
      });
      return "failed";
    }
  }

  private async cleanup(item: LocalCapture): Promise<void> {
    const uris = [item.local_audio_uri, ...item.attachments.map((a) => a.uri)];
    for (const uri of uris) {
      if (!uri) continue;
      try {
        await this.deps.files.remove(uri);
      } catch {
        // A leftover temp file is harmless; the capture is already on the server.
      }
    }
  }
}

/** `process-capture` refuses empty text, so a files-only capture is described by its file names. */
export function captureText(rawText: string, attachments: readonly { name: string }[]): string {
  const text = rawText.trim();
  if (text.length > 0 || attachments.length === 0) return text;
  return `Attachments: ${attachments.map((a) => a.name).join(", ")}`;
}

/** SQLite row shape of `outbox_captures`. */
export interface OutboxRow {
  client_id: string;
  kind: string;
  source: string;
  raw_text: string | null;
  local_audio_uri: string | null;
  audio_path: string | null;
  local_attachment_uris: string;
  status: "pending" | "syncing" | "failed";
  retry_count: number;
  next_retry_at: string | null;
  last_error: string | null;
  created_at: string;
  user_id: string | null;
}

export function captureToRow(item: LocalCapture): OutboxRow {
  return {
    client_id: item.client_id,
    kind: item.kind,
    source: item.source,
    raw_text: item.raw_text,
    local_audio_uri: item.local_audio_uri,
    audio_path: item.audio_path,
    local_attachment_uris: JSON.stringify(item.attachments),
    status: item.state === "sending" ? "syncing" : item.state === "failed" ? "failed" : "pending",
    retry_count: item.attempts,
    next_retry_at: item.next_attempt_at,
    last_error: item.last_error,
    created_at: item.created_at,
    user_id: item.owner_id,
  };
}

export function rowToCapture(row: OutboxRow): LocalCapture {
  return {
    client_id: row.client_id,
    kind: row.kind === "audio" ? "audio" : "text",
    source: row.source === "share" ? "share" : "android",
    raw_text: row.raw_text,
    local_audio_uri: row.local_audio_uri,
    audio_path: row.audio_path,
    state: row.status === "syncing" ? "sending" : row.status,
    attempts: row.retry_count,
    last_error: row.last_error,
    next_attempt_at: row.next_retry_at,
    created_at: row.created_at,
    attachments: parseAttachments(row.local_attachment_uris),
    owner_id: row.user_id ?? null,
  };
}

function parseAttachments(json: string): PendingAttachment[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? (value as PendingAttachment[]) : [];
  } catch {
    return [];
  }
}
