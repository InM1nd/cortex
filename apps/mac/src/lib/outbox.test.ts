import { describe, expect, it } from "vitest";
import { DEFAULT_RETRY_POLICY, MAX_ATTACHMENT_BYTES, type TablesInsert } from "@cortex/core";
import { captureAccess, forgetUser, lastSignedInUserId, rememberUser } from "./auth.ts";
import {
  OutboxSyncEngine,
  SyncError,
  audioStoragePath,
  fromBase64,
  memoryBlobStore,
  memoryOutboxStore,
  nextWakeDelayMs,
  sqliteOutbox,
  toBase64,
  type Bucket,
  type SyncRemote,
} from "./outbox.ts";
import { memoryStore } from "./storage.ts";
import type { SqlDatabase } from "./tauriBridge.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "99999999-9999-4999-8999-999999999999";
const T0 = new Date("2026-12-04T10:00:00.000Z");

class FakeRemote implements SyncRemote {
  /** null = no valid session (signed out, or offline with an expired JWT). */
  user: string | null = USER;
  calls: string[] = [];
  uploads = new Map<string, { bytes: Uint8Array<ArrayBuffer>; contentType: string }>();
  captures = new Map<string, { id: string; row: { raw_text: string | null; audio_path: string | null; source: string } }>();
  attachments = new Map<string, TablesInsert<"attachments">>();
  fail: Partial<Record<"upload" | "capture" | "attachment", Error>> = {};

  async userId() {
    return this.user;
  }
  async upload(bucket: Bucket, path: string, bytes: Uint8Array<ArrayBuffer>, contentType: string) {
    this.calls.push(`upload:${bucket}:${path}`);
    this.throwIf("upload");
    this.uploads.set(`${bucket}/${path}`, { bytes, contentType });
  }
  async upsertCapture(row: { client_id: string; raw_text: string | null; audio_path: string | null; source: string }) {
    this.calls.push(`capture:${row.client_id}`);
    this.throwIf("capture");
    const id = this.captures.get(row.client_id)?.id ?? `cap-${this.captures.size + 1}`;
    this.captures.set(row.client_id, { id, row });
    return id;
  }
  async insertAttachment(row: TablesInsert<"attachments">) {
    this.calls.push(`attachment:${row.id}`);
    this.throwIf("attachment");
    if (row.id) this.attachments.set(row.id, row);
  }
  private throwIf(step: "upload" | "capture" | "attachment") {
    const error = this.fail[step];
    if (error) {
      delete this.fail[step];
      throw error;
    }
  }
}

function setup() {
  const store = memoryOutboxStore();
  const blobs = memoryBlobStore();
  const remote = new FakeRemote();
  let n = 0;
  let now = T0;
  const engine = new OutboxSyncEngine({
    store,
    blobs,
    remote,
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    now: () => now,
  });
  return { store, blobs, remote, engine, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

const bytes = (text: string) => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;

describe("offline capture with an expired session", () => {
  it("lets the spotlight capture under lastSignedInUserId when there is no session", () => {
    const kv = memoryStore();
    expect(captureAccess(null, lastSignedInUserId(kv))).toEqual({ allowed: false, ownerId: null, mode: "signed-out" });
    rememberUser(USER, kv);
    expect(captureAccess(null, lastSignedInUserId(kv))).toEqual({ allowed: true, ownerId: USER, mode: "offline" });
    expect(captureAccess({ user: { id: USER } } as never, lastSignedInUserId(kv)).mode).toBe("online");
    forgetUser(kv);
    expect(lastSignedInUserId(kv)).toBeNull();
  });

  it("queues locally without a session and uploads once the same user is back", async () => {
    const { engine, remote, store } = setup();
    remote.user = null; // JWT expired, refresh failed offline
    const item = await engine.enqueue({ kind: "text", raw_text: "  мысль на бегу  ", owner_id: USER });
    expect(item).toMatchObject({ source: "mac", raw_text: "мысль на бегу", owner_id: USER, state: "pending" });

    const offline = await engine.flush();
    expect(offline.signedOut).toBe(true);
    expect(remote.calls).toEqual([]);
    expect(store.items.size).toBe(1);

    remote.user = USER;
    const online = await engine.flush();
    expect(online).toMatchObject({ synced: 1, signedOut: false });
    expect(store.items.size).toBe(0);
    expect([...remote.captures.values()][0]?.row).toMatchObject({ raw_text: "мысль на бегу", source: "mac" });
  });

  it("never uploads another user's offline captures", async () => {
    const { engine, remote, store } = setup();
    await engine.enqueue({ kind: "text", raw_text: "чужое", owner_id: OTHER_USER });
    await engine.enqueue({ kind: "text", raw_text: "моё", owner_id: USER });
    const result = await engine.flush();
    expect(result).toMatchObject({ synced: 1, foreign: 1 });
    expect([...store.items.values()].map((i) => i.raw_text)).toEqual(["чужое"]);
  });

  it("treats a throwing session lookup as signed out", async () => {
    const { engine, remote } = setup();
    remote.userId = async () => {
      throw new Error("fetch failed");
    };
    await engine.enqueue({ kind: "text", raw_text: "x", owner_id: USER });
    expect((await engine.flush()).signedOut).toBe(true);
  });
});

describe("OutboxSyncEngine", () => {
  it("uploads audio with an extension matching the recorder MIME before the capture row", async () => {
    const { engine, remote, blobs } = setup();
    const item = await engine.enqueue({ kind: "audio", audio: { name: "voice", mime: "audio/mp4", bytes: bytes("aac") }, owner_id: USER });
    expect(blobs.blobs.size).toBe(1);
    await engine.flush();
    const path = audioStoragePath(USER, item.client_id, "audio/mp4");
    expect(path.endsWith(".m4a")).toBe(true);
    expect(remote.calls).toEqual([`upload:audio:${path}`, `capture:${item.client_id}`]);
    expect(remote.uploads.get(`audio/${path}`)?.contentType).toBe("audio/mp4");
    expect(blobs.blobs.size).toBe(0);
  });

  it("strips codec parameters and keeps webm for Chromium recordings", () => {
    expect(audioStoragePath(USER, "c", "audio/webm;codecs=opus")).toBe(`${USER}/c.webm`);
  });

  it("uploads attachments idempotently and describes files-only captures", async () => {
    const { engine, remote, store } = setup();
    const item = await engine.enqueue({
      kind: "text",
      raw_text: "",
      owner_id: USER,
      attachments: [{ name: "Отчёт.pdf", mime: "application/pdf", bytes: bytes("%PDF") }],
    });
    expect(item.raw_text).toBe("Attachments: Отчёт.pdf");
    remote.fail.attachment = new Error("network down");
    const first = await engine.flush();
    expect(first.interrupted).toBe(true);
    const parked = [...store.items.values()][0];
    expect(parked?.attempts).toBe(1);
    expect(parked?.next_attempt_at).toBe(new Date(T0.getTime() + DEFAULT_RETRY_POLICY.baseDelayMs).toISOString());

    await engine.flush({ force: true });
    expect(store.items.size).toBe(0);
    const row = [...remote.attachments.values()][0];
    expect(row).toMatchObject({ filename: "Отчёт.pdf", capture_id: "cap-1", bytes: 4 });
    expect(row?.storage_path).toMatch(new RegExp(`^${USER}/[0-9a-f-]+/otchet\\.pdf$`));
    expect(row?.sha256).toMatch(/^[0-9a-f]{64}$/);
    // Same capture id reused on the retry (upsert on client_id).
    expect(remote.captures.size).toBe(1);
  });

  it("rejects oversized and empty input before anything is stored", async () => {
    const { engine, store } = setup();
    const huge = { name: "big.bin", mime: "", bytes: new Uint8Array(MAX_ATTACHMENT_BYTES + 1) };
    await expect(engine.enqueue({ kind: "text", raw_text: "x", owner_id: USER, attachments: [huge] })).rejects.toThrow("25 MB");
    await expect(engine.enqueue({ kind: "text", raw_text: "   ", owner_id: USER })).rejects.toThrow("Empty");
    expect(store.items.size).toBe(0);
  });

  it("parks permanent errors as failed and can retry them", async () => {
    const { engine, remote, store } = setup();
    await engine.enqueue({ kind: "text", raw_text: "x", owner_id: USER });
    remote.fail.capture = new SyncError("violates check constraint", false);
    expect((await engine.flush()).failed).toBe(1);
    expect([...store.items.values()][0]?.state).toBe("failed");
    expect((await engine.flush()).synced).toBe(0);
    await engine.retryFailed(USER);
    expect((await engine.flush()).synced).toBe(1);
  });

  it("retries and discards only the signed-in account's failed captures", async () => {
    const { engine, remote, store } = setup();
    await engine.enqueue({ kind: "text", raw_text: "mine", owner_id: USER });
    await engine.enqueue({ kind: "text", raw_text: "theirs", owner_id: OTHER_USER });
    // Park both as failed directly: the other account's item never uploads under this session.
    for (const item of store.items.values()) store.items.set(item.client_id, { ...item, state: "failed" });
    await engine.retryFailed(USER);
    const states = () => Object.fromEntries([...store.items.values()].map((i) => [i.raw_text, i.state]));
    expect(states()).toEqual({ mine: "pending", theirs: "failed" });
    store.items.forEach((item, id) => store.items.set(id, { ...item, state: "failed" }));
    expect(await engine.discardFailed(USER)).toBe(1);
    expect(states()).toEqual({ theirs: "failed" });
    void remote;
  });

  it("rejects recordings over the upload limit", async () => {
    const { engine, store } = setup();
    const audio = { name: "voice", mime: "audio/mp4", bytes: new Uint8Array(MAX_ATTACHMENT_BYTES + 1) };
    await expect(engine.enqueue({ kind: "audio", audio, owner_id: USER })).rejects.toThrow("25 MB");
    expect(store.items.size).toBe(0);
  });

  it("waits until the backoff is due, then wakes on time", async () => {
    const { engine, remote, advance } = setup();
    await engine.enqueue({ kind: "text", raw_text: "x", owner_id: USER });
    remote.fail.capture = new Error("offline");
    await engine.flush();
    const items = await engine.list();
    expect(nextWakeDelayMs(items, T0)).toBe(DEFAULT_RETRY_POLICY.baseDelayMs);
    expect((await engine.flush()).synced).toBe(0);
    advance(DEFAULT_RETRY_POLICY.baseDelayMs);
    expect((await engine.flush()).synced).toBe(1);
    expect(nextWakeDelayMs([], T0)).toBeNull();
  });

  it("recovers items left in `sending` by a crash", async () => {
    const { engine, store } = setup();
    const item = await engine.enqueue({ kind: "text", raw_text: "x", owner_id: USER });
    await store.put({ ...item, state: "sending" });
    await engine.recover();
    expect([...store.items.values()][0]?.state).toBe("pending");
  });
});

describe("sqliteOutbox", () => {
  /** Tiny fake of plugin-sql that understands exactly the statements the store issues. */
  function fakeDb(): SqlDatabase & { tables: Record<string, Map<string, Record<string, unknown>>> } {
    const tables: Record<string, Map<string, Record<string, unknown>>> = { outbox_captures: new Map(), outbox_blobs: new Map() };
    return {
      tables,
      async execute(query, values = []) {
        const v = values as string[];
        if (query.startsWith("CREATE")) return;
        if (query.includes("INTO outbox_captures")) tables.outbox_captures?.set(v[0] ?? "", { client_id: v[0], created_at: v[2], data: v[3] });
        else if (query.includes("INTO outbox_blobs")) tables.outbox_blobs?.set(v[0] ?? "", { data: v[1] });
        else if (query.includes("DELETE FROM outbox_captures")) tables.outbox_captures?.delete(v[0] ?? "");
        else if (query.includes("DELETE FROM outbox_blobs")) tables.outbox_blobs?.delete(v[0] ?? "");
      },
      async select<T>(query: string, values: unknown[] = []) {
        if (query.includes("FROM outbox_captures")) return [...(tables.outbox_captures?.values() ?? [])] as T;
        const row = tables.outbox_blobs?.get(String(values[0]));
        return (row ? [row] : []) as T;
      },
    };
  }

  it("persists captures and binary blobs across engine instances", async () => {
    const db = fakeDb();
    const first = await sqliteOutbox(db);
    const engine = new OutboxSyncEngine({ ...first, remote: new FakeRemote(), uuid: () => crypto.randomUUID() });
    const audio = new Uint8Array([0, 255, 1, 254, 128]);
    const item = await engine.enqueue({ kind: "audio", audio: { name: "v", mime: "audio/mp4", bytes: audio }, owner_id: USER });

    const reopened = await sqliteOutbox(db);
    const [restored] = await reopened.store.list();
    expect(restored).toMatchObject({ client_id: item.client_id, owner_id: USER, audio_mime: "audio/mp4" });
    expect([...(await reopened.blobs.read(restored?.local_audio_uri ?? ""))]).toEqual([...audio]);
  });

  it("round-trips base64 for large binary buffers", () => {
    const big = new Uint8Array(200_000).map((_, i) => i % 256);
    expect(fromBase64(toBase64(big))).toEqual(big);
  });
});
