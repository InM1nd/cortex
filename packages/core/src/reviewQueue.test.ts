import { describe, expect, it } from "vitest";
import { drainReviewQueue, keyValueReviewStore, ReviewServerError, type ReviewJob, type ReviewRemote } from "./reviewQueue.ts";

function memoryKv() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

const job = (captureId: string, kind: "accept" | "discard" | "requeue", queuedAt: string): ReviewJob<string> => ({
  captureId,
  title: captureId,
  decision: kind === "accept" ? { kind, drafts: ["draft"] } : { kind },
  queuedAt,
  error: null,
});

function remote(statuses: Record<string, string | null>, opts: { offlineAfter?: number; refuse?: string[] } = {}) {
  const applied: string[] = [];
  let reads = 0;
  const api: ReviewRemote<string> = {
    async captureStatus(id) {
      if (opts.offlineAfter !== undefined && reads >= opts.offlineAfter) throw new TypeError("Load failed");
      reads += 1;
      return statuses[id] ?? null;
    },
    async apply(j) {
      if (opts.refuse?.includes(j.captureId)) throw new Error("permission denied for table notes");
      applied.push(`${j.decision.kind}:${j.captureId}`);
    },
  };
  return { api, applied };
}

describe("drainReviewQueue", () => {
  it("replays oldest first and empties the queue", async () => {
    const store = keyValueReviewStore<string>(memoryKv(), "q");
    await store.put(job("b", "discard", "2026-12-10T10:02:00Z"));
    await store.put(job("a", "accept", "2026-12-10T10:01:00Z"));
    await store.put(job("c", "requeue", "2026-12-10T10:03:00Z"));
    const { api, applied } = remote({ a: "proposed", b: "proposed", c: "failed" });
    expect(await drainReviewQueue(store, api)).toEqual({ applied: 3, skipped: 0, failed: 0, offline: false });
    expect(applied).toEqual(["accept:a", "discard:b", "requeue:c"]);
    expect(store.listNow()).toEqual([]);
  });

  it("keeps every job when the server is off, and the rest when it drops mid-way", async () => {
    const store = keyValueReviewStore<string>(memoryKv(), "q");
    await store.put(job("a", "accept", "1"));
    await store.put(job("b", "accept", "2"));
    const off = remote({ a: "proposed", b: "proposed" }, { offlineAfter: 0 });
    expect((await drainReviewQueue(store, off.api)).offline).toBe(true);
    expect(store.listNow().map((j) => [j.captureId, j.error])).toEqual([["a", null], ["b", null]]);

    const flaky = remote({ a: "proposed", b: "proposed" }, { offlineAfter: 1 });
    expect(await drainReviewQueue(store, flaky.api)).toEqual({ applied: 1, skipped: 0, failed: 0, offline: true });
    expect(store.listNow().map((j) => j.captureId)).toEqual(["b"]);
  });

  it("drops decisions already made on another device instead of overriding them", async () => {
    const store = keyValueReviewStore<string>(memoryKv(), "q");
    await store.put(job("kept-elsewhere", "accept", "1"));
    await store.put(job("deleted", "discard", "2"));
    await store.put(job("fixed-elsewhere", "requeue", "3"));
    const { api, applied } = remote({ "kept-elsewhere": "discarded", deleted: null, "fixed-elsewhere": "proposed" });
    expect(await drainReviewQueue(store, api)).toEqual({ applied: 0, skipped: 3, failed: 0, offline: false });
    expect(applied).toEqual([]);
    expect(store.listNow()).toEqual([]);
  });

  it("parks a refused job with its error and goes on; parked jobs wait for Retry", async () => {
    const store = keyValueReviewStore<string>(memoryKv(), "q");
    await store.put(job("bad", "accept", "1"));
    await store.put(job("good", "accept", "2"));
    const { api, applied } = remote({ bad: "proposed", good: "proposed" }, { refuse: ["bad"] });
    expect(await drainReviewQueue(store, api)).toEqual({ applied: 1, skipped: 0, failed: 1, offline: false });
    expect(applied).toEqual(["accept:good"]);
    expect(store.listNow()).toMatchObject([{ captureId: "bad", error: "permission denied for table notes" }]);
    expect((await drainReviewQueue(store, api)).failed).toBe(0); // not retried on its own
  });

  it("parks a job when captureStatus returns a server error instead of treating it as offline", async () => {
    const store = keyValueReviewStore<string>(memoryKv(), "q");
    await store.put(job("a", "accept", "1"));
    await store.put(job("b", "accept", "2"));
    const applied: string[] = [];
    const api: ReviewRemote<string> = {
      async captureStatus(id) {
        if (id === "a") throw new ReviewServerError("JWT expired");
        return "proposed";
      },
      async apply(j) {
        applied.push(j.captureId);
      },
    };
    expect(await drainReviewQueue(store, api)).toEqual({ applied: 1, skipped: 0, failed: 1, offline: false });
    expect(applied).toEqual(["b"]);
    expect(store.listNow()).toMatchObject([{ captureId: "a", error: "JWT expired" }]);
  });

  it("keeps one job per capture: the newest decision wins", async () => {
    const store = keyValueReviewStore<string>(memoryKv(), "q");
    await store.put(job("a", "accept", "1"));
    await store.put(job("a", "discard", "2"));
    expect(store.listNow().map((j) => j.decision.kind)).toEqual(["discard"]);
  });
});
