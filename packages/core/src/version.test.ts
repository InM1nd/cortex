import { describe, expect, it } from "vitest";
import { compareVersions, isNewerVersion } from "./version.ts";

describe("compareVersions", () => {
  it.each([
    ["1.2.10", "1.2.9", 1],
    ["v1.0.0", "1.0.0", 0],
    ["1.0", "1.0.0", 0],
    ["0.9.9", "1.0.0", -1],
    ["1.0.0-beta.1", "1.0.0", -1],
    ["1.0.0-beta.2", "1.0.0-beta.1", 1],
    ["1.0.0+build.5", "1.0.0", 0],
  ])("%s vs %s = %i", (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected);
  });

  it("never treats garbage as newer", () => {
    for (const bad of ["", "latest", "1.x", "../1.0.0", "9999999.0.0"]) {
      expect(isNewerVersion(bad, "0.1.0"), bad).toBe(false);
    }
    expect(isNewerVersion("0.2.0", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false);
  });
});
