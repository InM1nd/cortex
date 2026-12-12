import { keyValueReviewStore, ReviewServerError, type ReviewJob, type ReviewRemote } from "@cortex/core";
import { acceptProposal, type ProposalDraft } from "./accept.ts";
import { supabaseAcceptApi, updateCapture, type CaptureRow } from "./notes.ts";
import { defaultStore, readJson, type KeyValueStore } from "./storage.ts";
import type { CortexClient } from "./supabase.ts";

export type MacReviewJob = ReviewJob<ProposalDraft>;

export const REVIEW_QUEUE_KEY = "cortex.reviewQueue";
export const CAPTURES_CACHE_KEY = "cortex.captures";

/** Review decisions waiting for the server, in localStorage (shared by the main and capture windows). */
export function reviewStore(store: KeyValueStore = defaultStore()) {
  return keyValueReviewStore<ProposalDraft>(store, REVIEW_QUEUE_KEY);
}

export function supabaseReviewRemote(client: CortexClient): ReviewRemote<ProposalDraft> {
  return {
    async captureStatus(captureId) {
      const { data, error } = await client.from("captures").select("status").eq("id", captureId).maybeSingle();
      if (error) {
        if (error.code) throw new ReviewServerError(error.message);
        throw new Error(error.message);
      }
      return data?.status ?? null;
    },
    async apply(job) {
      const { decision, captureId } = job;
      if (decision.kind === "accept") await acceptProposal(supabaseAcceptApi(client), captureId, decision.drafts);
      else if (decision.kind === "discard") await updateCapture(client, captureId, { status: "discarded" });
      else await updateCapture(client, captureId, { status: "queued", retry_count: 0, error: null });
    },
  };
}

/** The last loaded open captures, so Review still lists them after a restart while the server is off. */
export function cachedCaptures(store: KeyValueStore = defaultStore()): CaptureRow[] {
  const rows = readJson<unknown>(store, CAPTURES_CACHE_KEY);
  return Array.isArray(rows) ? (rows as CaptureRow[]) : [];
}

export function cacheCaptures(rows: readonly CaptureRow[], store: KeyValueStore = defaultStore()): void {
  try {
    store.setItem(CAPTURES_CACHE_KEY, JSON.stringify(rows));
  } catch {
    // quota: the cache is a convenience
  }
}
