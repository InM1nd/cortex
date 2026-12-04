import { describe, expect, it } from "vitest";
import {
  DEFAULT_RETRY_POLICY,
  canRetry,
  createOutboxItem,
  markAttemptFailed,
  markSending,
  markSent,
  nextRetryDelayMs,
  toCaptureInsert,
} from "./outbox.ts";

const now = new Date("2026-12-04T10:00:00.000Z");
const CLIENT_ID = "6f1c2c9a-6b7e-4c1e-9d2a-0a1b2c3d4e5f";

describe("createOutboxItem", () => {
  it("creates a pending text item with a stable client_id", () => {
    const item = createOutboxItem({ kind: "text", source: "android", raw_text: "idea" }, now, CLIENT_ID);
    expect(item).toMatchObject({
      client_id: CLIENT_ID,
      kind: "text",
      raw_text: "idea",
      local_audio_uri: null,
      state: "pending",
      attempts: 0,
      created_at: now.toISOString(),
    });
  });

  it("generates a UUID when none is given", () => {
    const item = createOutboxItem({ kind: "audio", source: "mac", local_audio_uri: "file:///a.m4a" }, now);
    expect(item.client_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(item.raw_text).toBeNull();
  });
});

describe("nextRetryDelayMs", () => {
  it("doubles per attempt and caps at the max delay", () => {
    expect(nextRetryDelayMs(1)).toBe(2_000);
    expect(nextRetryDelayMs(2)).toBe(4_000);
    expect(nextRetryDelayMs(3)).toBe(8_000);
    expect(nextRetryDelayMs(30)).toBe(DEFAULT_RETRY_POLICY.maxDelayMs);
    expect(nextRetryDelayMs(0)).toBe(2_000);
  });

  it("adds at most 25% jitter", () => {
    expect(nextRetryDelayMs(1, DEFAULT_RETRY_POLICY, 0.5)).toBe(2_250);
    expect(nextRetryDelayMs(1, DEFAULT_RETRY_POLICY, 5)).toBeLessThanOrEqual(2_500);
    expect(nextRetryDelayMs(1, DEFAULT_RETRY_POLICY, -1)).toBe(2_000);
  });
});

describe("state transitions", () => {
  const base = createOutboxItem({ kind: "text", source: "android", raw_text: "x" }, now, CLIENT_ID);

  it("schedules a retry after a failure and keeps the client_id", () => {
    const failed = markAttemptFailed(markSending(base), "offline", now);
    expect(failed).toMatchObject({
      client_id: CLIENT_ID,
      state: "pending",
      attempts: 1,
      last_error: "offline",
      next_attempt_at: "2026-12-04T10:00:02.000Z",
    });
    expect(canRetry(failed, now)).toBe(false);
    expect(canRetry(failed, new Date("2026-12-04T10:00:02.000Z"))).toBe(true);
  });

  it("gives up after maxAttempts", () => {
    const policy = { ...DEFAULT_RETRY_POLICY, maxAttempts: 2 };
    const once = markAttemptFailed(base, "e1", now, policy);
    const twice = markAttemptFailed(once, "e2", now, policy);
    expect(twice).toMatchObject({ state: "failed", attempts: 2, last_error: "e2", next_attempt_at: null });
    expect(canRetry(twice, new Date("2030-01-01"), policy)).toBe(false);
  });

  it("only retries pending items", () => {
    expect(canRetry(base, now)).toBe(true);
    expect(canRetry(markSending(base), now)).toBe(false);
    expect(canRetry(markSent(base), now)).toBe(false);
  });

  it("does not mutate the input", () => {
    const snapshot = structuredClone(base);
    markAttemptFailed(base, "x", now);
    markSent(base);
    expect(base).toEqual(snapshot);
  });
});

describe("toCaptureInsert", () => {
  it("maps a text item to an idempotent capture row", () => {
    const item = createOutboxItem({ kind: "text", source: "share", raw_text: "hi" }, now, CLIENT_ID);
    expect(toCaptureInsert(item)).toEqual({
      client_id: CLIENT_ID,
      source: "share",
      kind: "text",
      raw_text: "hi",
      audio_path: null,
    });
  });

  it("requires audio to be uploaded first", () => {
    const item = createOutboxItem({ kind: "audio", source: "android", local_audio_uri: "file:///a" }, now, CLIENT_ID);
    expect(() => toCaptureInsert(item)).toThrow(/uploaded/);
    expect(toCaptureInsert({ ...item, audio_path: "uid/a.m4a" }).audio_path).toBe("uid/a.m4a");
  });
});
