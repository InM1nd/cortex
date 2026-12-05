import { describe, expect, it } from "vitest";
import {
  captureStatusLabel,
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
