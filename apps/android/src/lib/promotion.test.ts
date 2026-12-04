import { describe, expect, it } from "vitest";
import { promotionTargets, type EnvironmentRow, type ProjectEnvironmentRow } from "./promotion";

const envs: EnvironmentRow[] = [
  { environment_key: "laptop", label: "Laptop", last_seen: "2026-12-01T00:00:00Z" },
  { environment_key: "desktop", label: "PC", last_seen: "2026-12-04T00:00:00Z" },
  { environment_key: "vps", label: null, last_seen: null },
];

const holders: ProjectEnvironmentRow[] = [
  { project_key: "github.com/me/cortex", environment_key: "laptop", last_seen: "2026-12-02T00:00:00Z" },
  { project_key: "github.com/me/cortex", environment_key: "desktop", last_seen: "2026-12-03T00:00:00Z" },
  { project_key: "github.com/me/other", environment_key: "vps", last_seen: "2026-12-04T00:00:00Z" },
];

describe("promotionTargets", () => {
  it("returns only environments that hold the note's project, most recently seen first", () => {
    const targets = promotionTargets("github.com/me/cortex", envs, holders);
    expect(targets.kind).toBe("ok");
    if (targets.kind !== "ok") return;
    expect(targets.environments.map((e) => e.environment_key)).toEqual(["desktop", "laptop"]);
  });

  it("explains when no connector has synced the repo yet", () => {
    expect(promotionTargets("github.com/me/new", envs, holders)).toEqual({ kind: "not-synced" });
    expect(promotionTargets("github.com/me/other", envs.slice(0, 2), holders)).toEqual({ kind: "not-synced" });
  });

  it("refuses notes without a repo-backed project", () => {
    expect(promotionTargets(null, envs, holders)).toEqual({ kind: "no-project" });
    expect(promotionTargets("_shared", envs, holders)).toEqual({ kind: "no-project" });
  });
});
