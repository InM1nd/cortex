import { describe, expect, it } from "vitest";
import { batchPayload, formatSource, groupHarvestDrafts, type HarvestDraft } from "./harvest.ts";

function draft(id: string, project_key: string | null, updated_at: string, tokens = 10): HarvestDraft {
  return {
    id,
    project_key,
    type: "solution",
    title: id,
    summary: "",
    body_md: "",
    source: {},
    token_estimate: tokens,
    version: 1,
    updated_at,
  };
}

describe("groupHarvestDrafts", () => {
  it("groups by project: named alphabetically, then _shared, then unassigned; newest first", () => {
    const groups = groupHarvestDrafts([
      draft("1", "zeta/app", "2026-12-01T00:00:00Z"),
      draft("2", null, "2026-12-01T00:00:00Z"),
      draft("3", "_shared", "2026-12-01T00:00:00Z"),
      draft("4", "alpha/lib", "2026-12-01T00:00:00Z", 5),
      draft("5", "alpha/lib", "2026-12-03T00:00:00Z", 7),
    ]);
    expect(groups.map((g) => g.project_key)).toEqual(["alpha/lib", "zeta/app", "_shared", null]);
    expect(groups[0]?.notes.map((n) => n.id)).toEqual(["5", "4"]);
    expect(groups[0]?.tokens).toBe(12);
  });

  it("returns no groups for no drafts", () => {
    expect(groupHarvestDrafts([])).toEqual([]);
  });
});

describe("batchPayload", () => {
  const notes = [draft("a", "p", "x"), draft("b", "p", "x"), draft("a", "p", "x")];

  it("accept-all moves drafts to active, guarded by status = draft", () => {
    expect(batchPayload(notes, "accept")).toEqual({ ids: ["a", "b"], from: "draft", patch: { status: "active" } });
  });

  it("reject-all archives", () => {
    expect(batchPayload(notes, "reject")?.patch).toEqual({ status: "archived" });
  });

  it("is null for an empty group", () => {
    expect(batchPayload([], "accept")).toBeNull();
  });
});

describe("formatSource", () => {
  it("formats repo, path, symbol and short commit", () => {
    expect(formatSource({ repo_key: "github.com/me/x", path: "src/a.ts", symbol: "run", commit: "abcdef1234" })).toBe(
      "github.com/me/x · src/a.ts#run @ abcdef1",
    );
    expect(formatSource({})).toBeNull();
  });
});
