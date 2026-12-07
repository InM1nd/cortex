import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("./secureStore", () => ({
  secureStore: {
    getItemAsync: async (key: string) => store.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => void store.set(key, value),
    deleteItemAsync: async (key: string) => void store.delete(key),
  },
}));

const {
  autoHue,
  getProjectStyles,
  HUE_HEX,
  parseProjectStyles,
  PROJECT_HUES,
  PROJECT_STYLE_KEY,
  projectColor,
  resetProjectStyles,
  setProjectStyle,
} = await import("./projectStyle");

describe("project colors", () => {
  it("has the 10 Mac hues with gamut-mapped hex", () => {
    expect(PROJECT_HUES).toEqual([250, 160, 90, 300, 200, 130, 340, 60, 25, 280]);
    expect(PROJECT_HUES.map((hue) => HUE_HEX[hue])).toEqual([
      "#60AAF3",
      "#4CBD88",
      "#C4A032",
      "#B191EA",
      "#00BBC3",
      "#89B559",
      "#DA83BE",
      "#DF8F48",
      "#EB827B",
      "#959AF4",
    ]);
  });

  it("hashes keys over the first 8 hues, with fixed shared/no-project colors", () => {
    expect(projectColor(null)).toBe("#717171");
    expect(projectColor("_shared")).toBe("#9E9E9E");
    let hash = 0;
    for (const ch of "ab") hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    expect(autoHue("ab")).toBe(PROJECT_HUES[hash % 8]);
    expect(projectColor("ab")).toBe(HUE_HEX[PROJECT_HUES[hash % 8]!]);
    for (const key of ["a", "github.com/inm1nd/cortex", "x/y/z", "_sharedx"]) {
      expect(PROJECT_HUES.slice(0, 8)).toContain(autoHue(key));
    }
  });

  it("prefers a picked hue, also for Shared", () => {
    expect(projectColor("ab", { ab: { hue: 25 } })).toBe("#EB827B");
    expect(projectColor("_shared", { _shared: { hue: 280 } })).toBe("#959AF4");
    expect(projectColor("ab", { ab: { hue: 999 } })).toBe(projectColor("ab"));
  });
});

describe("project style store", () => {
  beforeEach(async () => {
    await resetProjectStyles();
    store.clear();
  });

  it("parses stored JSON defensively", () => {
    expect(parseProjectStyles(null)).toEqual({});
    expect(parseProjectStyles("not json")).toEqual({});
    expect(parseProjectStyles(JSON.stringify({ a: { icon: "i:cpu", hue: 250 }, b: { icon: 4, hue: 7 }, c: "x" }))).toEqual({
      a: { icon: "i:cpu", hue: 250 },
      b: {},
    });
  });

  it("saves, clears and resets marks", async () => {
    await setProjectStyle("k", { icon: "i:board", hue: 300 });
    await setProjectStyle("e", { icon: " 🚀 " });
    expect(getProjectStyles()).toEqual({ k: { icon: "i:board", hue: 300 }, e: { icon: "🚀" } });
    await vi.waitFor(() => expect(JSON.parse(store.get(PROJECT_STYLE_KEY) ?? "{}")).toEqual(getProjectStyles()));
    await setProjectStyle("k", {});
    expect(getProjectStyles()).toEqual({ e: { icon: "🚀" } });
    await resetProjectStyles();
    expect(getProjectStyles()).toEqual({});
    expect(store.has(PROJECT_STYLE_KEY)).toBe(false);
  });
});
