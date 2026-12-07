import { describe, expect, it } from "vitest";
import { outline } from "./outline.ts";
import { ACCOUNT_CACHE_KEYS, clearAccountData } from "./accountData.ts";
import { clearDraft, loadDraft, saveDraft, type NoteDraft } from "./drafts.ts";
import { pinnedIds, rangeBetween, setPinned } from "./pins.ts";
import { projectStyles, resetProjectStyles, setProjectStyle } from "./projectStyle.ts";
import { memoryStore } from "./storage.ts";
import { resolvedTheme } from "../state/uiStyle.ts";

const draft: NoteDraft = {
  fields: { title: "T", summary: "", type: "note", project_key: null, tagText: "a, b", body_md: "# hi" },
  baseVersion: 3,
  savedAt: "2026-12-05T10:00:00Z",
};

describe("drafts", () => {
  it("round-trips, clears, and rejects malformed or foreign-shaped data", () => {
    const store = memoryStore();
    expect(loadDraft("n1", store)).toBeNull();
    saveDraft("n1", draft, store);
    expect(loadDraft("n1", store)).toEqual(draft);
    clearDraft("n1", store);
    expect(loadDraft("n1", store)).toBeNull();
    store.setItem("cortex.draft.n2", "{not json");
    expect(loadDraft("n2", store)).toBeNull();
    store.setItem("cortex.draft.n3", JSON.stringify({ fields: { title: 1 }, baseVersion: 1, savedAt: "x" }));
    expect(loadDraft("n3", store)).toBeNull();
  });
});

describe("pins", () => {
  it("pins newest first, unpins, and survives corrupt storage", () => {
    const store = memoryStore();
    setPinned("a", true, store);
    setPinned("b", true, store);
    expect(pinnedIds(store)).toEqual(["b", "a"]);
    setPinned("a", false, store);
    expect(pinnedIds(store)).toEqual(["b"]);
    store.setItem("cortex.notes.pinned", "oops");
    expect(pinnedIds(store)).toEqual([]);
    store.setItem("cortex.notes.pinned", JSON.stringify(["x", 5, null]));
    expect(pinnedIds(store)).toEqual(["x"]);
  });

  it("selects ranges in list order either way", () => {
    const order = ["a", "b", "c", "d"];
    expect(rangeBetween(order, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(order, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(order, null, "c")).toEqual(["c"]);
    expect(rangeBetween(order, "zz", "c")).toEqual(["c"]);
    expect(rangeBetween(order, "a", "zz")).toEqual([]);
  });
});

describe("account data", () => {
  it("removes cached notes and pins on sign-out but keeps UI preferences", () => {
    const store = memoryStore({ "cortex.noteIndex": "[]", "cortex.notes.pinned": "[]", "cortex.ui.style": "console" });
    clearAccountData(store);
    for (const key of ACCOUNT_CACHE_KEYS) expect(store.getItem(key)).toBeNull();
    expect(store.getItem("cortex.ui.style")).toBe("console");
  });
});

describe("outline", () => {
  it("lists ATX headings with levels and lines, skipping fenced code", () => {
    const md = ["# Title", "text", "```sh", "# not a heading", "```", "## Part two ##", "~~~", "### hidden", "~~~", "###### Deep"].join("\n");
    expect(outline(md)).toEqual([
      { level: 1, text: "Title", line: 1, index: 0 },
      { level: 2, text: "Part two", line: 6, index: 1 },
      { level: 6, text: "Deep", line: 10, index: 2 },
    ]);
    expect(outline("#nospace\nplain")).toEqual([]);
  });
});

describe("project styles", () => {
  it("keeps valid icon/hue, drops junk, and resets on clear", () => {
    const store = memoryStore({ "cortex.projects.style": JSON.stringify({ a: { icon: "🧠", hue: 400 }, b: "junk", c: { icon: 5, hue: "x" } }) });
    resetProjectStyles();
    expect(projectStyles(store)).toEqual({ a: { icon: "🧠", hue: 40 }, c: {} });
    setProjectStyle("a", {}, store);
    expect(JSON.parse(store.getItem("cortex.projects.style") ?? "{}")).not.toHaveProperty("a");
    resetProjectStyles();
    expect(projectStyles(memoryStore({ "cortex.projects.style": "{not json" }))).toEqual({});
    resetProjectStyles();
  });
});

describe("theme", () => {
  it("resolves the skin default and explicit choices", () => {
    expect(resolvedTheme("console", "skin")).toBe("dark");
    expect(resolvedTheme("desk", "skin")).toBe("light");
    expect(resolvedTheme("desk", "dark")).toBe("dark");
    expect(resolvedTheme("console", "light")).toBe("light");
  });
});
