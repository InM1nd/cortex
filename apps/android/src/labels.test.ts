import { describe, expect, it } from "vitest";
import {
  attachmentStatusLabel,
  captureStatusLabel,
  dayGroup,
  groupNotes,
  groupNotesByDay,
  linkGroupLabel,
  noteStatusLabel,
  plural,
  providerLabel,
  relativeTime,
  timeAgo,
  sourceLabel,
  effortLabel,
  formatBytes,
  formatDate,
  formatDateTime,
  noteTypeLabel,
  projectLabel,
  promotionLabel,
  RETENTION,
} from "./labels";

describe("English labels", () => {
  it("names capture statuses", () => {
    expect(Object.fromEntries(Object.entries(captureStatusLabel).map(([k, v]) => [k, v.text]))).toEqual({
      queued: "Queued",
      transcribing: "Transcribing",
      triaging: "Triaging",
      proposed: "Ready for review",
      accepted: "Accepted",
      discarded: "Discarded",
      failed: "Failed",
    });
  });

  it("names note types, promotions, effort and retention", () => {
    expect(noteTypeLabel.decision).toBe("Decision (ADR)");
    expect(noteTypeLabel.snippet).toBe("Snippet");
    expect(Object.values(promotionLabel).map((l) => l.text)).toEqual(["Board: pending", "Board: claimed", "On board", "Board: failed"]);
    expect(effortLabel).toEqual({ low: "Low", medium: "Medium", high: "High" });
    expect(RETENTION.map((r) => r.label)).toEqual(["7 days", "14 days", "30 days", "90 days", "Forever"]);
  });

  it("labels projects", () => {
    expect(projectLabel(null)).toBe("No project");
    expect(projectLabel("_shared")).toBe("Shared");
    expect(projectLabel("github.com/me/repo")).toBe("repo");
  });

  it("formats bytes and dates in English", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
    const iso = new Date(2026, 11, 5, 14, 30).toISOString();
    expect(formatDateTime(iso)).toMatch(/^5 Dec,? 14:30$/);
    expect(formatDate(iso)).toBe("05/12/2026");
  });

  it("contains no Cyrillic", () => {
    const all = JSON.stringify([captureStatusLabel, noteTypeLabel, promotionLabel, effortLabel, RETENTION, projectLabel(null)]);
    expect(all).not.toMatch(/[\u0400-\u04FF]/);
  });
});

describe("Console helpers", () => {
  it("formats relative time", () => {
    const now = new Date(2026, 11, 6, 12, 0).getTime();
    const ago = (ms: number) => new Date(now - ms).toISOString();
    expect(relativeTime(ago(20_000), now)).toBe("now");
    expect(relativeTime(ago(18 * 60_000), now)).toBe("18m");
    expect(relativeTime(ago(3 * 3_600_000), now)).toBe("3h");
    expect(relativeTime(new Date(2026, 11, 2, 9, 0).toISOString(), now)).toBe("Wed");
    expect(relativeTime(new Date(2026, 11, 4, 9, 0).toISOString(), new Date(2026, 11, 20).getTime())).toBe("4 Dec");
  });

  it("buckets days and groups notes in order", () => {
    const now = new Date(2026, 11, 6, 12, 0);
    const at = (d: number, h = 10) => new Date(2026, 11, d, h).toISOString();
    expect(dayGroup(at(6, 1), now)).toBe("Today");
    expect(dayGroup(at(5, 23), now)).toBe("Yesterday");
    expect(dayGroup(at(1), now)).toBe("This week");
    expect(dayGroup(new Date(2026, 10, 20).toISOString(), now)).toBe("Earlier");
    const notes = [{ id: "a", updated_at: at(6) }, { id: "b", updated_at: at(2) }, { id: "c", updated_at: at(5) }, { id: "d", updated_at: at(6, 8) }];
    expect(groupNotesByDay(notes, now).map((g) => [g.group, g.notes.map((n) => n.id)])).toEqual([
      ["Today", ["a", "d"]],
      ["Yesterday", ["c"]],
      ["This week", ["b"]],
    ]);
  });

  it("formats long ages", () => {
    const now = new Date(2026, 11, 6, 12, 0).getTime();
    const ago = (ms: number) => new Date(now - ms).toISOString();
    expect(timeAgo(ago(10_000), now)).toBe("just now");
    expect(timeAgo(ago(18 * 60_000), now)).toBe("18 min ago");
    expect(timeAgo(ago(3 * 3_600_000), now)).toBe("3 h ago");
    expect(timeAgo(ago(30 * 3_600_000), now)).toBe("yesterday");
    expect(timeAgo(ago(4 * 86_400_000), now)).toBe("4 days ago");
  });

  it("groups notes by date, project, type or not at all", () => {
    const now = new Date(2026, 11, 6, 12, 0);
    const at = (d: number) => new Date(2026, 11, d, 10).toISOString();
    const notes = [
      { id: "a", updated_at: at(6), project_key: "github.com/me/zeta", type: "task" as const },
      { id: "b", updated_at: at(5), project_key: null, type: "idea" as const },
      { id: "c", updated_at: at(5), project_key: "_shared", type: "task" as const },
      { id: "d", updated_at: at(1), project_key: "github.com/me/alpha", type: "note" as const },
    ];
    const shape = (by: Parameters<typeof groupNotes>[1]) => groupNotes(notes, by, now).map((g) => [g.title, g.notes.map((n) => n.id)]);
    expect(shape("date")).toEqual([
      ["Today", ["a"]],
      ["Yesterday", ["b", "c"]],
      ["This week", ["d"]],
    ]);
    expect(shape("project")).toEqual([
      ["alpha", ["d"]],
      ["zeta", ["a"]],
      ["Shared", ["c"]],
      ["No project", ["b"]],
    ]);
    expect(groupNotes(notes, "project", now)[3]?.projectKey).toBeNull();
    expect(shape("type")).toEqual([
      ["Idea", ["b"]],
      ["Task", ["a", "c"]],
      ["Note", ["d"]],
    ]);
    expect(shape("none")).toEqual([["All notes", ["a", "b", "c", "d"]]]);
    expect(groupNotes([], "none", now)).toEqual([]);
  });

  it("matches the Mac copy for sources, links, statuses and providers", () => {
    expect(sourceLabel).toEqual({ android: "Android", mac: "Mac", mcp: "MCP", share: "Share sheet", tandem: "Tandem" });
    expect(["relates", "derived_from", "duplicates", "implements", "supersedes"].map((k) => linkGroupLabel(k, "out"))).toEqual([
      "Related",
      "Derived from",
      "Duplicates",
      "Implements",
      "Replaces",
    ]);
    expect(["relates", "derived_from", "duplicates", "implements", "supersedes"].map((k) => linkGroupLabel(k, "in"))).toEqual([
      "Related",
      "Source for",
      "Duplicated by",
      "Implemented by",
      "Replaced by",
    ]);
    expect(noteStatusLabel.archived).toBe("Archived");
    expect(providerLabel).toEqual({ anthropic: "Anthropic", gemini: "Gemini", openai: "OpenAI" });
  });

  it("labels attachments and plurals", () => {
    expect(attachmentStatusLabel.ready.text).toBe("ready");
    expect(plural(1, "capture")).toBe("1 capture");
    expect(plural(2, "capture")).toBe("2 captures");
  });
});
