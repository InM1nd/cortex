import { describe, expect, it, vi } from "vitest";
import { captureAccess, LAST_USER_KEY, lastSignedInUserId, onSignedIn, signOutAndWipe, type AccountCache } from "./account";
import { OutboxSyncEngine, captureToRow, rowToCapture, type LocalCapture, type OutboxStore, type SyncRemote } from "./outboxSync";
import type { KeyValueStore } from "./secureStorage";

vi.mock("expo-secure-store", () => ({ getItemAsync: vi.fn(), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
const { normalizeConnection } = await import("./config");

const ALICE = "a0000000-0000-4000-8000-00000000000a";
const BOB = "b0000000-0000-4000-8000-00000000000b";

function memoryKv(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItemAsync: async (key) => data.get(key) ?? null,
    setItemAsync: async (key, value) => void data.set(key, value),
    deleteItemAsync: async (key) => void data.delete(key),
  };
}

/** In-memory stand-in for the SQLite caches in db.ts: rows keyed by user, reads scoped to the current user. */
function memoryCache() {
  const rows = new Map<string, string[]>();
  let user: string | null = null;
  const cache: AccountCache & { put(note: string): void; read(): string[]; rows: typeof rows } = {
    rows,
    setUser: (id) => void (user = id),
    wipe: async () => rows.clear(),
    put(note) {
      if (user) rows.set(user, [...(rows.get(user) ?? []), note]);
    },
    read: () => (user ? (rows.get(user) ?? []) : []),
  };
  return cache;
}

describe("offline capture after the JWT expired", () => {
  it("keeps the last signed-in user from SecureStore", async () => {
    const kv = memoryKv();
    const cache = memoryCache();
    expect(captureAccess(null, await lastSignedInUserId(kv))).toEqual({ allowed: false, ownerId: null, mode: "signed-out" });
    await onSignedIn(kv, cache, ALICE);
    expect(kv.data.get(LAST_USER_KEY)).toBe(ALICE);
    // App restarted offline: no session (refresh failed), but capture still works for alice.
    expect(captureAccess(null, await lastSignedInUserId(kv))).toEqual({ allowed: true, ownerId: ALICE, mode: "offline" });
    expect(captureAccess(BOB, ALICE)).toEqual({ allowed: true, ownerId: BOB, mode: "online" });
  });
});

describe("account isolation of the local cache", () => {
  it("sign-out wipes the cache and the remembered user even if the network sign-out fails", async () => {
    const kv = memoryKv();
    const cache = memoryCache();
    await onSignedIn(kv, cache, ALICE);
    cache.put("alice secret");
    await signOutAndWipe(kv, cache, () => Promise.reject(new Error("offline")));
    expect(cache.rows.size).toBe(0);
    expect(cache.read()).toEqual([]);
    expect(await lastSignedInUserId(kv)).toBeNull();
    expect(captureAccess(null, await lastSignedInUserId(kv)).allowed).toBe(false);
  });

  it("a different account signing in never sees the previous account's cache", async () => {
    const kv = memoryKv();
    const cache = memoryCache();
    await onSignedIn(kv, cache, ALICE);
    cache.put("alice secret");
    await onSignedIn(kv, cache, BOB);
    expect(cache.read()).toEqual([]);
    expect(cache.rows.has(ALICE)).toBe(false);
    cache.put("bob note");
    // Same account again keeps its cache.
    await onSignedIn(kv, cache, BOB);
    expect(cache.read()).toEqual(["bob note"]);
  });
});

class MemoryStore implements OutboxStore {
  rows = new Map<string, LocalCapture>();
  async list() {
    return [...this.rows.values()].map((item) => rowToCapture(captureToRow(item)));
  }
  async put(item: LocalCapture) {
    this.rows.set(item.client_id, structuredClone(item));
  }
  async remove(clientId: string) {
    this.rows.delete(clientId);
  }
}

function engineFor(owner: { current: string | null }, sessionUser: { current: string | null }) {
  const store = new MemoryStore();
  const sent: { owner: string; text: string | null }[] = [];
  let seq = 0;
  const remote: SyncRemote = {
    userId: async () => sessionUser.current,
    upload: async () => {},
    upsertCapture: async (row) => {
      sent.push({ owner: sessionUser.current ?? "?", text: row.raw_text ?? null });
      return `cap-${++seq}`;
    },
    insertAttachment: async () => {},
  };
  const engine = new OutboxSyncEngine({
    store,
    remote,
    files: { read: async () => new Uint8Array(1), sha256: async () => "x", remove: async () => {} },
    uuid: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
    owner: () => owner.current,
  });
  return { engine, store, sent };
}

describe("outbox isolation", () => {
  it("queues offline captures for the remembered user and uploads them only under that account", async () => {
    const owner = { current: ALICE as string | null };
    const session = { current: null as string | null };
    const { engine, store, sent } = engineFor(owner, session);
    await engine.enqueue({ kind: "text", source: "android", raw_text: "alice offline idea" });
    expect([...store.rows.values()][0]?.owner_id).toBe(ALICE);
    expect(captureToRow([...store.rows.values()][0]!).user_id).toBe(ALICE);

    expect((await engine.flush()).signedOut).toBe(true);

    // Bob signs in on the same phone: alice's capture is not sent under bob's account.
    session.current = BOB;
    owner.current = BOB;
    const bobRun = await engine.flush({ force: true });
    expect(bobRun).toMatchObject({ synced: 0, foreign: 1 });
    expect(sent).toEqual([]);
    expect(store.rows.size).toBe(1);

    session.current = ALICE;
    const aliceRun = await engine.flush({ force: true });
    expect(aliceRun).toMatchObject({ synced: 1, foreign: 0 });
    expect(sent).toEqual([{ owner: ALICE, text: "alice offline idea" }]);
  });

  it("legacy rows without an owner survive the SQLite round-trip as null", () => {
    const row = captureToRow({
      client_id: "c",
      kind: "text",
      source: "android",
      raw_text: "x",
      local_audio_uri: null,
      audio_path: null,
      state: "pending",
      attempts: 0,
      last_error: null,
      next_attempt_at: null,
      created_at: "2026-12-04T10:00:00.000Z",
      attachments: [],
      owner_id: null,
    });
    expect(rowToCapture({ ...row, user_id: undefined as unknown as null }).owner_id).toBeNull();
  });
});

describe("server URL validation", () => {
  it("normalizeConnection accepts https and localhost http only", () => {
    const anonKey = "x".repeat(30);
    expect(normalizeConnection({ url: " https://cortex.example.ts.net:8443/ ", anonKey })).toEqual({
      url: "https://cortex.example.ts.net:8443",
      anonKey,
    });
    expect(normalizeConnection({ url: "http://127.0.0.1:54321", anonKey })).toEqual({ url: "http://127.0.0.1:54321", anonKey });
    for (const url of ["http://192.168.1.5:8000", "javascript:alert(1)", "file:///sdcard/x", "https://u:p@cortex.example.com", "cortex"]) {
      expect(typeof normalizeConnection({ url, anonKey }), url).toBe("string");
    }
  });
});
