/**
 * Review decisions made while the server is unreachable (the home PC is off). The device keeps them
 * and replays them later, so a kept capture never comes back as "not saved".
 */
export type ReviewDecision<D> =
  | { kind: "accept"; drafts: D[] }
  | { kind: "discard" }
  /** A failed capture sent back for another processing attempt. */
  | { kind: "requeue" };

export interface ReviewJob<D> {
  captureId: string;
  /** For the "Waiting for the server" list. */
  title: string;
  decision: ReviewDecision<D>;
  queuedAt: string;
  /** Set when the server was reachable but refused the job; it waits for Retry or Drop. */
  error: string | null;
}

/** One job per capture: a newer decision replaces an older one. */
export interface ReviewQueueStore<D> {
  list(): Promise<ReviewJob<D>[]>;
  put(job: ReviewJob<D>): Promise<void>;
  remove(captureId: string): Promise<void>;
}

/** Thrown by `captureStatus` when the server answered with an error (e.g. RLS or expired JWT) rather than being unreachable. */
export class ReviewServerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewServerError";
  }
}

export interface ReviewRemote<D> {
  /** The capture's current status, null when it is gone. Throws ReviewServerError on server refusals, or other errors when unreachable. */
  captureStatus(captureId: string): Promise<string | null>;
  apply(job: ReviewJob<D>): Promise<void>;
}

export interface DrainResult {
  applied: number;
  /** Decided on another device meanwhile (or deleted): dropped without writing. */
  skipped: number;
  failed: number;
  /** Stopped because the server didn't answer; the remaining jobs wait. */
  offline: boolean;
}

const EXPECTED_STATUS: Record<ReviewDecision<unknown>["kind"], string> = {
  accept: "proposed",
  discard: "proposed",
  requeue: "failed",
};

/**
 * Replays waiting jobs oldest first. Reading the capture's status doubles as the reachability check,
 * so being offline costs nothing and never marks a job failed. A write that fails while the server
 * did answer is kept with its error instead of blocking the jobs behind it.
 */
export async function drainReviewQueue<D>(store: ReviewQueueStore<D>, remote: ReviewRemote<D>): Promise<DrainResult> {
  const result: DrainResult = { applied: 0, skipped: 0, failed: 0, offline: false };
  const jobs = (await store.list()).filter((job) => job.error === null).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  for (const job of jobs) {
    let status: string | null;
    try {
      status = await remote.captureStatus(job.captureId);
    } catch (error) {
      if (error instanceof ReviewServerError) {
        await store.put({ ...job, error: error.message });
        result.failed += 1;
        continue;
      }
      result.offline = true;
      break;
    }
    if (status !== EXPECTED_STATUS[job.decision.kind]) {
      await store.remove(job.captureId);
      result.skipped += 1;
      continue;
    }
    try {
      await remote.apply(job);
      await store.remove(job.captureId);
      result.applied += 1;
    } catch (error) {
      await store.put({ ...job, error: error instanceof Error ? error.message : String(error) });
      result.failed += 1;
    }
  }
  return result;
}

/** A synchronous key-value store (Mac `localStorage`) as a queue: the whole list under one key. */
export function keyValueReviewStore<D>(
  kv: { getItem(key: string): string | null; setItem(key: string, value: string): void },
  key: string,
): ReviewQueueStore<D> & { listNow(): ReviewJob<D>[] } {
  const listNow = (): ReviewJob<D>[] => {
    try {
      const parsed: unknown = JSON.parse(kv.getItem(key) ?? "[]");
      return Array.isArray(parsed) ? (parsed as ReviewJob<D>[]) : [];
    } catch {
      return [];
    }
  };
  const save = (jobs: ReviewJob<D>[]) => kv.setItem(key, JSON.stringify(jobs));
  return {
    listNow,
    list: async () => listNow(),
    put: async (job) => save([...listNow().filter((j) => j.captureId !== job.captureId), job]),
    remove: async (captureId) => save(listNow().filter((j) => j.captureId !== captureId)),
  };
}
