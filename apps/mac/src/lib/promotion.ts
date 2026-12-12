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

/** A Tandem connector silent for longer than this is offline. */
export const ENVIRONMENT_OFFLINE_MS = 10 * 60 * 1000;

export function isEnvironmentOffline(lastSeen: string | null, now = Date.now()): boolean {
  return lastSeen === null || now - seenAt(lastSeen) > ENVIRONMENT_OFFLINE_MS;
}

/**
 * "Waiting for Tandem on <label> (offline since …)" for a pending promotion whose environment is
 * offline; null while the environment is online. `since` formats `last_seen` for the app.
 */
export function pendingDeliveryHint(
  promotion: { status: string; environment_key: string },
  environments: readonly EnvironmentRow[],
  since: (iso: string) => string,
  now = Date.now(),
): string | null {
  if (promotion.status !== "pending") return null;
  const env = environments.find((e) => e.environment_key === promotion.environment_key);
  const lastSeen = env?.last_seen ?? null;
  if (!isEnvironmentOffline(lastSeen, now)) return null;
  const label = env?.label || promotion.environment_key;
  return `Waiting for Tandem on ${label} (${lastSeen ? `offline since ${since(lastSeen)}` : "offline"})`;
}

function seenAt(value: string | null): number {
  return value ? Date.parse(value) || 0 : 0;
}
