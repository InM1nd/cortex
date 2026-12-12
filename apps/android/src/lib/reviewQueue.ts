import { ReviewServerError, type ReviewJob, type ReviewRemote } from "@cortex/core";
import { acceptProposal, type ProposalDraft } from "./accept";
import { supabaseAcceptApi } from "./notes";
import type { CortexClient } from "./supabase";

export type AndroidReviewJob = ReviewJob<ProposalDraft>;

export function supabaseReviewRemote(client: CortexClient): ReviewRemote<ProposalDraft> {
  const update = async (captureId: string, patch: { status: "discarded" } | { status: "queued"; retry_count: 0; error: null }) => {
    const { error } = await client.from("captures").update(patch).eq("id", captureId);
    if (error) throw new Error(error.message);
  };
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
      // Back to `queued` re-fires the DB webhook (captures_notify_requeue).
      else if (decision.kind === "requeue") await update(captureId, { status: "queued", retry_count: 0, error: null });
      else await update(captureId, { status: "discarded" });
    },
  };
}
