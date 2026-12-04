import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkFreshness, formatCheckReport, summarizeTabula } from "./check.ts";
import { FakeStore, gitCmd, makeNote, makeRepo } from "./test/fakes.ts";

describe("brain check", () => {
  it("flags a note stale when its source file changes and clears it when the file is reverted", async () => {
    const repo = makeRepo();
    const original = "export const retry = () => 1;\n";
    writeFileSync(join(repo, "retry.ts"), original);
    gitCmd(repo, "add", ".");
    gitCmd(repo, "commit", "-qm", "init");
    const blobSha = gitCmd(repo, "hash-object", "retry.ts");

    const store = new FakeStore();
    const note = makeNote({
      slug: "retry",
      source: { repo_key: "github.com/me/app", path: "retry.ts", blob_sha: blobSha },
    });
    const unrelated = makeNote({ slug: "other", source: { repo_key: "github.com/x/y", path: "retry.ts", blob_sha: "0" } });
    const noBlob = makeNote({ slug: "no-blob", source: { repo_key: "github.com/me/app", path: "retry.ts" } });
    store.notes.push(note, unrelated, noBlob);

    let report = await checkFreshness(store, repo);
    expect(report.repoKey).toBe("github.com/me/app");
    expect(report.notes).toEqual([{ id: note.id, title: "retry", path: "retry.ts", stale: false, changed: false, reason: "match" }]);
    expect(store.updates).toHaveLength(0);

    writeFileSync(join(repo, "retry.ts"), "export const retry = () => 2;\n");
    report = await checkFreshness(store, repo);
    expect(report.notes[0]).toMatchObject({ stale: true, changed: true, reason: "modified" });
    expect(note.stale).toBe(true);

    writeFileSync(join(repo, "retry.ts"), original);
    report = await checkFreshness(store, repo);
    expect(report.notes[0]).toMatchObject({ stale: false, changed: true, reason: "match" });
    expect(note.stale).toBe(false);

    unlinkSync(join(repo, "retry.ts"));
    report = await checkFreshness(store, repo);
    expect(report.notes[0]).toMatchObject({ stale: true, reason: "missing" });
    expect(formatCheckReport(report)).toContain("⚠ stale");
    expect(store.updates.map((u) => u.patch)).toEqual([{ stale: true }, { stale: false }, { stale: true }]);
  });

  it("records .tabula/ENTRY.md on the repo's project card once", async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, ".tabula"));
    writeFileSync(join(repo, ".tabula", "ENTRY.md"), "# guide\n");
    const store = new FakeStore();
    store.projects.push({ key: "github.com/me/app", aliases: [] });
    expect((await checkFreshness(store, repo)).tabulaRecorded).toBe("github.com/me/app");
    expect(store.projects[1]?.tabula_entry_path).toBe(".tabula/ENTRY.md");
    expect((await checkFreshness(store, repo)).tabulaRecorded).toBeNull();
  });

  it("summarizes tabula check --json", () => {
    expect(
      summarizeTabula({ status: "stale", changed: ["README.md"], affected_sections: ["entry/2"], sections: {} }),
    ).toBe("tabula: stale · 1 changed source(s) (README.md) · 1 affected section(s)");
    expect(summarizeTabula({ status: "current", changed: [], affected_sections: [] })).toBe(
      "tabula: current · 0 changed source(s) · 0 affected section(s)",
    );
  });
});
