import { describe, expect, it } from "vitest";
import { ACCENTS, buildFonts, buildPalette, DEFAULT_UI_STYLE, mix, parseUiStyle, resolveAccent, resolveTheme } from "./theme";

describe("theme preference", () => {
  it("resolves Default to dark and System to the OS scheme", () => {
    expect(resolveTheme("skin", "light")).toBe("dark");
    expect(resolveTheme("system", "light")).toBe("light");
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("system", null)).toBe("dark");
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
  });

  it("parses stored prefs with defaults for anything unknown", () => {
    expect(parseUiStyle(null)).toEqual(DEFAULT_UI_STYLE);
    expect(parseUiStyle("{broken")).toEqual(DEFAULT_UI_STYLE);
    expect(DEFAULT_UI_STYLE.reviewLayout).toBe("cards");
    expect(parseUiStyle(JSON.stringify({ theme: "light", accent: "blue", reviewLayout: "list", notesDensity: "compact", notesGrouping: "type" }))).toEqual({
      skin: "console",
      theme: "light",
      accent: "blue",
      reviewLayout: "list",
      notesDensity: "compact",
      notesGrouping: "type",
    });
    expect(parseUiStyle(JSON.stringify({ theme: "sepia", accent: "teal", notesGrouping: 3 }))).toEqual(DEFAULT_UI_STYLE);
    expect(parseUiStyle(JSON.stringify({ skin: "desk" })).skin).toBe("desk");
    expect(parseUiStyle(JSON.stringify({ skin: "paper" })).skin).toBe("console");
  });

  it("follows the skin for Default theme and accent, like the Mac", () => {
    expect(DEFAULT_UI_STYLE.skin).toBe("console");
    expect(resolveTheme("skin", "dark", "desk")).toBe("light");
    expect(resolveTheme("dark", "light", "desk")).toBe("dark");
    expect(resolveAccent("skin", "desk")).toBe("graphite");
    expect(resolveAccent("blue", "desk")).toBe("blue");
  });
});

describe("desk skin", () => {
  it("uses the Mac Desk tokens and larger reading type", () => {
    const desk = buildPalette("light", "graphite", "desk");
    expect([desk.bg, desk.surface, desk.chrome, desk.skin]).toEqual(["#ECECEE", "#FFFFFF", "#FFFFFF", "desk"]);
    expect(buildPalette("dark", "graphite", "desk").bg).toBe("#08080A");
    expect(buildPalette("light", "graphite", "desk")).not.toBe(buildPalette("light", "graphite"));
    expect(buildFonts(desk).body.fontSize).toBeGreaterThan(buildFonts(buildPalette("light", "graphite")).body.fontSize);
  });
});

describe("palettes", () => {
  it("keeps Bazalt dark and the Mac light tokens", () => {
    const dark = buildPalette("dark", "vermilion");
    const light = buildPalette("light", "vermilion");
    expect([dark.bg, dark.surface, dark.text, dark.danger]).toEqual(["#0A0A0A", "#111111", "#F5F5F5", "#FB414A"]);
    expect([light.bg, light.surface, light.border, light.text, light.selection, light.record]).toEqual([
      "#FAFAFB",
      "#FFFFFF",
      "#E1E1E2",
      "#18181B",
      "#C7DDF9",
      "#EA2413",
    ]);
  });

  it("resolves accents per theme with readable accent text", () => {
    expect(resolveAccent("skin")).toBe("vermilion");
    expect(buildPalette("dark", "blue").accent).toBe(ACCENTS.blue.dark);
    expect(buildPalette("light", "blue").accent).toBe("#076BE3");
    expect(buildPalette("dark", "graphite").accentText).toBe("#101010");
    expect(buildPalette("light", "amber").accentText).toBe("#101010");
    expect(buildPalette("light", "violet").accentText).toBe("#FFFFFF");
  });

  it("tints accentSurface as a flat mix over the surface", () => {
    expect(mix("#FFFFFF", "#000000", 0.5)).toBe("#808080");
    expect(buildPalette("dark", "vermilion").accentSurface).toBe(mix("#FF1B00", "#111111", 0.2));
    expect(buildPalette("light", "green").accentSurface).toBe(mix("#008B4F", "#FFFFFF", 0.12));
  });

  it("returns the same object per theme and accent (stable style cache key)", () => {
    expect(buildPalette("light", "pink")).toBe(buildPalette("light", "pink"));
    expect(buildPalette("light", "pink")).not.toBe(buildPalette("dark", "pink"));
  });
});
