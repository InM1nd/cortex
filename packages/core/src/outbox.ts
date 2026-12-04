import type { CaptureKind, CaptureSource } from "./schemas.ts";

export type OutboxState = "pending" | "sending" | "sent" | "failed";

/**
 * A capture waiting on the device. `client_id` becomes `captures.client_id`, so a resend after a
 * lost response upserts onto `(owner_id, client_id)` instead of creating a duplicate.
 */
export interface OutboxItem {
  client_id: string;
  source: CaptureSource;
  kind: CaptureKind;
  raw_text: string | null;
  /** Device-local file for an audio capture until it is uploaded. */
  local_audio_uri: string | null;
  /** Storage path once the audio upload succeeded; reused on retries. */
  audio_path: string | null;
  state: OutboxState;
  attempts: number;
  last_error: string | null;
  next_attempt_at: string | null;
  created_at: string;
}

export interface RetryPolicy {
  baseDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  baseDelayMs: 2_000,
  maxDelayMs: 15 * 60_000,
  maxAttempts: 8,
};

export type NewOutboxItem =
  | { kind: "text"; source: CaptureSource; raw_text: string }
  | { kind: "audio"; source: CaptureSource; local_audio_uri: string };

export function createOutboxItem(
  input: NewOutboxItem,
  now: Date,
  clientId: string = crypto.randomUUID(),
): OutboxItem {
  return {
    client_id: clientId,
    source: input.source,
    kind: input.kind,
    raw_text: input.kind === "text" ? input.raw_text : null,
    local_audio_uri: input.kind === "audio" ? input.local_audio_uri : null,
    audio_path: null,
    state: "pending",
    attempts: 0,
    last_error: null,
    next_attempt_at: null,
    created_at: now.toISOString(),
  };
}

/** Exponential backoff for the attempt that just failed (1-based); `jitter` in [0, 1). */
export function nextRetryDelayMs(
  attempts: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  jitter = 0,
): number {
  const exponent = Math.max(0, attempts - 1);
  const delay = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** exponent);
  return Math.round(delay * (1 + Math.min(Math.max(jitter, 0), 0.999) * 0.25));
}

export function markSending(item: OutboxItem): OutboxItem {
  return { ...item, state: "sending" };
}

export function markSent(item: OutboxItem): OutboxItem {
  return { ...item, state: "sent", last_error: null, next_attempt_at: null };
}

export function markAttemptFailed(
  item: OutboxItem,
  error: string,
  now: Date,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  jitter = 0,
): OutboxItem {
  const attempts = item.attempts + 1;
  if (attempts >= policy.maxAttempts) {
    return { ...item, attempts, state: "failed", last_error: error, next_attempt_at: null };
  }
  const delay = nextRetryDelayMs(attempts, policy, jitter);
  return {
    ...item,
    attempts,
    state: "pending",
    last_error: error,
    next_attempt_at: new Date(now.getTime() + delay).toISOString(),
  };
}

export function canRetry(
  item: OutboxItem,
  now: Date,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
): boolean {
  if (item.state !== "pending" || item.attempts >= policy.maxAttempts) return false;
  return item.next_attempt_at === null || Date.parse(item.next_attempt_at) <= now.getTime();
}

/** Row for `captures` upsert with `onConflict: "owner_id,client_id"`. */
export function toCaptureInsert(item: OutboxItem): {
  client_id: string;
  source: CaptureSource;
  kind: CaptureKind;
  raw_text: string | null;
  audio_path: string | null;
} {
  if (item.kind === "audio" && item.audio_path === null) {
    throw new Error("audio capture must be uploaded before it is inserted");
  }
  return {
    client_id: item.client_id,
    source: item.source,
    kind: item.kind,
    raw_text: item.raw_text,
    audio_path: item.audio_path,
  };
}

