import { describe, expect, it } from "vitest";
import { DEFAULT_RETRY_POLICY, MAX_ATTACHMENT_BYTES, type TablesInsert } from "@cortex/core";
import {
  OutboxSyncEngine,
  SyncError,
  captureToRow,
  rowToCapture,
  type Bucket,
  type LocalCapture,
  type OutboxStore,
  type SyncRemote,
} from "./outboxSync";

const USER = "11111111-1111-4111-8111-111111111111";

class MemoryStore implements OutboxStore {
  rows = new Map<string, LocalCapture>();
  async list() {
    // Round-trip through the SQLite row mapping so the tests cover it too.
    return [...this.rows.values()].map((item) => rowToCapture(captureToRow(item)));
  }
  async put(item: LocalCapture) {
    this.rows.set(item.client_id, structuredClone(item));
  }
  async remove(clientId: string) {
    this.rows.delete(clientId);
  }
}

class FakeRemote implements SyncRemote {
  user: string | null = USER;
  calls: string[] = [];
  uploads = new Map<string, Uint8Array<ArrayBuffer>>();
  captures = new Map<string, { id: string; row: unknown }>();
  attachments = new Map<string, TablesInsert<"attachments">>();
  failNext: Partial<Record<"upload" | "capture" | "attachment", Error>> = {};

  async userId() {
    return this.user;
  }
  async upload(bucket: Bucket, path: string, bytes: Uint8Array<ArrayBuffer>) {
    this.calls.push(`upload:${bucket}:${path}`);
    this.throwIfArmed("upload");
    this.uploads.set(`${bucket}/${path}`, bytes);
  }
  async upsertCapture(row: { client_id: string }) {
    this.calls.push(`capture:${row.client_id}`);
    this.throwIfArmed("capture");
    const existing = this.captures.get(row.client_id);
    const id = existing?.id ?? `cap-${this.captures.size + 1}`;
    this.captures.set(row.client_id, { id, row });
    return id;
  }
  async insertAttachment(row: TablesInsert<"attachments">) {
    this.calls.push(`attachment:${row.id}`);
    this.throwIfArmed("attachment");
    if (row.id) this.attachments.set(row.id, row);
  }
  private throwIfArmed(step: "upload" | "capture" | "attachment") {
    const error = this.failNext[step];
    if (error) {
      delete this.failNext[step];
      throw error;
    }
  }
}

function setup() {
  let clock = new Date("2026-12-04T10:00:00.000Z");
  let seq = 0;
  const store = new MemoryStore();
  const remote = new FakeRemote();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const removed: string[] = [];
  const engine = new OutboxSyncEngine({
    store,
    remote,
    files: {
      read: async (uri) => {
        const bytes = files.get(uri);
        if (!bytes) throw new SyncError(`missing ${uri}`, false);
        return bytes;
      },
      sha256: async (bytes) => `sha-${bytes.byteLength}`,
      remove: async (uri) => {
        removed.push(uri);
      },
    },
    uuid: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
    now: () => clock,
  });
  return {
    engine,
    store,
    remote,
    files,
    removed,
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

describe("OutboxSyncEngine", () => {
  it("queues offline and keeps the item until a sync succeeds", async () => {
    const t = setup();
    t.remote.failNext.capture = new TypeError("Network request failed");
    const item = await t.engine.enqueue({ kind: "text", source: "android", raw_text: "  купить молоко " });
    expect(item.raw_text).toBe("купить молоко");

    const first = await t.engine.flush();
    expect(first).toMatchObject({ synced: 0, interrupted: true });
    const [queued] = await t.store.list();
    expect(queued).toMatchObject({ state: "pending", attempts: 1, last_error: "Network request failed" });
    expect(queued?.next_attempt_at).toBe("2026-12-04T10:00:02.000Z");

    // Not due yet: nothing is sent.
    await t.engine.flush();
    expect(t.remote.captures.size).toBe(0);

    t.advance(DEFAULT_RETRY_POLICY.baseDelayMs);
    const second = await t.engine.flush();
    expect(second.synced).toBe(1);
    expect(t.store.rows.size).toBe(0);
    expect(t.remote.captures.get(item.client_id)?.row).toMatchObject({
      client_id: item.client_id,
      kind: "text",
      source: "android",
      raw_text: "купить молоко",
      audio_path: null,
    });
  });

  it("reuses client_id on resend after a lost response, so the server upsert stays idempotent", async () => {
    const t = setup();
    const item = await t.engine.enqueue({ kind: "text", source: "share", raw_text: "x" });
    // The insert landed server-side, then the attachment step failed transiently.
    await t.store.put({
      ...item,
      attachments: [{ id: "att-1", uri: "file:///outbox/a.pdf", name: "a.pdf", mime: "application/pdf", bytes: 3, uploaded: false }],
    });
    t.files.set("file:///outbox/a.pdf", new Uint8Array([1, 2, 3]));
    t.remote.failNext.attachment = new TypeError("timeout");
    await t.engine.flush();
    await t.engine.flush({ force: true });

    expect(t.remote.calls.filter((c) => c.startsWith("capture:"))).toEqual([
      `capture:${item.client_id}`,
      `capture:${item.client_id}`,
    ]);
    expect(t.remote.captures.size).toBe(1);
    expect(t.remote.attachments.size).toBe(1);
  });

  it("uploads audio before inserting the capture and records audio_path for retries", async () => {
    const t = setup();
    t.files.set("file:///outbox/rec.m4a", new Uint8Array(10));
    const item = await t.engine.enqueue({ kind: "audio", source: "android", local_audio_uri: "file:///outbox/rec.m4a" });
    t.remote.failNext.capture = new TypeError("offline");

    await t.engine.flush();
    const path = `${USER}/${item.client_id}.m4a`;
    expect(t.remote.calls).toEqual([`upload:audio:${path}`, `capture:${item.client_id}`]);
    expect((await t.store.list())[0]?.audio_path).toBe(path);

    await t.engine.flush({ force: true });
    // Audio is not re-uploaded once its storage path is known.
    expect(t.remote.calls.filter((c) => c.startsWith("upload:audio"))).toHaveLength(1);
    expect(t.remote.captures.get(item.client_id)?.row).toMatchObject({ kind: "audio", audio_path: path, raw_text: null });
    expect(t.removed).toContain("file:///outbox/rec.m4a");
  });

  it("resumes attachments after a partial failure and links them to the capture", async () => {
    const t = setup();
    t.files.set("file:///outbox/1.jpg", new Uint8Array(4));
    t.files.set("file:///outbox/2.pdf", new Uint8Array(8));
    const item = await t.engine.enqueue({
      kind: "text",
      source: "share",
      raw_text: "",
      attachments: [
        { uri: "file:///outbox/1.jpg", name: "Фото 1.JPG", mime: "image/jpeg", bytes: 4 },
        { uri: "file:///outbox/2.pdf", name: "doc.pdf", mime: "application/pdf", bytes: 8 },
      ],
    });
    expect(item.raw_text).toBe("Attachments: Фото 1.JPG, doc.pdf");
    const [first, second] = item.attachments;

    // Fail the second upload only.
    const realUpload = t.remote.upload.bind(t.remote);
    let uploads = 0;
    t.remote.upload = async (bucket, path, bytes) => {
      uploads += 1;
      if (uploads === 2) throw new TypeError("connection reset");
      return realUpload(bucket, path, bytes);
    };
    await t.engine.flush();
    const [pending] = await t.store.list();
    expect(pending?.attachments.map((a) => a.uploaded)).toEqual([true, false]);

    await t.engine.flush({ force: true });
    expect(t.store.rows.size).toBe(0);
    expect(t.remote.attachments.get(first!.id)).toMatchObject({
      capture_id: "cap-1",
      storage_path: `${USER}/${first!.id}/foto-1.jpg`,
      filename: "Фото 1.JPG",
      bytes: 4,
      sha256: "sha-4",
    });
    expect(t.remote.attachments.get(second!.id)).toMatchObject({ storage_path: `${USER}/${second!.id}/doc.pdf` });
    // First attachment uploaded exactly once.
    expect(t.remote.calls.filter((c) => c === `attachment:${first!.id}`)).toHaveLength(1);
    expect(t.removed).toEqual(["file:///outbox/1.jpg", "file:///outbox/2.pdf"]);
  });

  it("parks permanent errors as failed without backoff and can retry or discard them", async () => {
    const t = setup();
    t.remote.failNext.capture = new SyncError("check constraint", false);
    const item = await t.engine.enqueue({ kind: "text", source: "android", raw_text: "x" });
    const result = await t.engine.flush();
    expect(result).toMatchObject({ failed: 1, interrupted: false });
    expect((await t.store.list())[0]).toMatchObject({ state: "failed", next_attempt_at: null });

    await t.engine.flush();
    expect(t.remote.captures.size).toBe(0);

    await t.engine.retryFailed();
    await t.engine.flush();
    expect(t.remote.captures.has(item.client_id)).toBe(true);

    t.remote.failNext.capture = new SyncError("bad", false);
    await t.engine.enqueue({ kind: "text", source: "android", raw_text: "y" });
    await t.engine.flush();
    expect(await t.engine.discardFailed()).toBe(1);
    expect(t.store.rows.size).toBe(0);
  });

  it("rejects attachments over 25 MB at enqueue time", async () => {
    const t = setup();
    await expect(
      t.engine.enqueue({
        kind: "text",
        source: "share",
        raw_text: "big",
        attachments: [{ uri: "file:///x", name: "x.mp4", mime: "video/mp4", bytes: MAX_ATTACHMENT_BYTES + 1 }],
      }),
    ).rejects.toThrow(/25 MB/);
    expect(t.store.rows.size).toBe(0);
  });

  it("does nothing while signed out and recovers items stuck in sending", async () => {
    const t = setup();
    const item = await t.engine.enqueue({ kind: "text", source: "android", raw_text: "x" });
    await t.store.put({ ...item, state: "sending" });
    t.remote.user = null;
    expect(await t.engine.flush()).toMatchObject({ signedOut: true, synced: 0 });

    await t.engine.recover();
    expect((await t.store.list())[0]?.state).toBe("pending");
    t.remote.user = USER;
    expect((await t.engine.flush()).synced).toBe(1);
  });

  it("runs flushes single-flight and picks up items enqueued mid-run", async () => {
    const t = setup();
    await t.engine.enqueue({ kind: "text", source: "android", raw_text: "a" });
    const first = t.engine.flush();
    await t.engine.enqueue({ kind: "text", source: "android", raw_text: "b" });
    const second = t.engine.flush();
    expect(second).toBe(first);
    expect((await first).synced).toBe(2);
    expect(t.remote.captures.size).toBe(2);
  });
});
