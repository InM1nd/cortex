// Shared with apps/android/src/lib/promotion.ts (kept in sync by hand).
import { SHARED_PROJECT_KEY, type Tables } from "@cortex/core";

export type EnvironmentRow = Pick<Tables<"tandem_environments">, "environment_key" | "label" | "last_seen">;
export type ProjectEnvironmentRow = Pick<Tables<"project_environments">, "project_key" | "environment_key" | "last_seen">;

export type PromotionTargets =
  | { kind: "ok"; environments: EnvironmentRow[] }
  | { kind: "no-project" }
  | { kind: "not-synced" };

/**
 * Only environments whose Tandem connector reported holding this project's repo. Most recently
 * seen first. `_shared` and unassigned notes have no repo, so there is no board to send them to.
 */
export function promotionTargets(
  projectKey: string | null,
  environments: readonly EnvironmentRow[],
  projectEnvironments: readonly ProjectEnvironmentRow[],
): PromotionTargets {
  if (!projectKey || projectKey === SHARED_PROJECT_KEY) return { kind: "no-project" };
  const holders = new Map<string, string | null>();
  for (const row of projectEnvironments) {
    if (row.project_key === projectKey) holders.set(row.environment_key, row.last_seen);
  }
  const matched = environments
    .filter((env) => holders.has(env.environment_key))
    .sort((a, b) => seenAt(holders.get(b.environment_key) ?? b.last_seen) - seenAt(holders.get(a.environment_key) ?? a.last_seen));
  return matched.length > 0 ? { kind: "ok", environments: matched } : { kind: "not-synced" };
}

function seenAt(value: string | null): number {
  return value ? Date.parse(value) || 0 : 0;
}
