import { describe, expect, it } from "vitest";
import { queryTerms, searchMirrorNotes, textTokens, type MirrorNote } from "./offline.ts";

let n = 0;
function note(over: Partial<MirrorNote>): MirrorNote {
  n++;
  return {
    id: `id-${n}`,
    type: "note",
    project_key: "_shared",
    slug: `note-${n}`,
    title: `Note ${n}`,
    summary: "",
    tags: [],
    status: "active",
    stale: false,
    token_estimate: 1,
    updated: "2026-12-01",
    body: "",
    ...over,
  };
}

const titles = (notes: readonly MirrorNote[], query: string, limit = 10) =>
  searchMirrorNotes(notes, { query, projectKeys: null, limit }).map((x) => x.title);

describe("offline tokenizer", () => {
  it("keeps -/. compounds with their parts and splits on /", () => {
    expect([...textTokens("[Supabase/Postgres] React-Native, Next.js")]).toEqual([
      "supabase",
      "postgres",
      "react-native",
      "react",
      "native",
      "next.js",
      "next",
      "js",
    ]);
    expect(queryTerms("  Supabase RLS supabase ")).toEqual(["supabase", "rls"]);
    expect(queryTerms("кеш офлайн")).toEqual(["кеш", "офлайн"]);
  });
});

describe("searchMirrorNotes", () => {
  it("matches whole tokens only: expo is not export, ui is not build", () => {
    const notes = [
      note({ title: "Export CSV", body: "export default build" }),
      note({ title: "Expo CNG", tags: ["expo", "react-native"] }),
      note({ title: "Quick build script", summary: "build output" }),
      note({ title: "Design tokens", tags: ["ui"] }),
    ];
    expect(titles(notes, "expo")).toEqual(["Expo CNG"]);
    expect(titles(notes, "ui")).toEqual(["Design tokens"]);
  });

  it("matches hyphenated compounds and their parts", () => {
    const notes = [
      note({ title: "React Native gestures", updated: "2026-11-01" }),
      note({ title: "Expo CNG", tags: ["react-native"], updated: "2026-10-01" }),
      note({ title: "React hooks" }),
    ];
    expect(titles(notes, "react-native")).toEqual(["Expo CNG"]);
    // Title hit and tag-part hit both score 3: the tie goes to the newer note.
    expect(titles(notes, "native")).toEqual(["React Native gestures", "Expo CNG"]);
  });

  it("ranks multi-word queries by weighted hits (OR across terms)", () => {
    const notes = [
      note({ title: "Supabase RLS: force on user tables", tags: ["supabase", "security"] }),
      note({ title: "Supabase storage paths", tags: ["supabase"] }),
      note({ title: "[Supabase/Postgres] pooling" }),
      note({ title: "Unrelated", body: "rules and releases" }),
    ];
    expect(titles(notes, "supabase rls")).toEqual([
      "Supabase RLS: force on user tables",
      "Supabase storage paths",
      "[Supabase/Postgres] pooling",
    ]);
  });

  it("matches Cyrillic words", () => {
    const notes = [note({ title: "Офлайн очередь" }), note({ title: "Офлайновый режим" })];
    expect(titles(notes, "офлайн")).toEqual(["Офлайн очередь"]);
  });

  it("lists an empty query newest first, title as tiebreaker, active only", () => {
    const notes = [
      note({ title: "Alpha", updated: "2026-01-01" }),
      note({ title: "Zulu", updated: "2026-12-09" }),
      note({ title: "Bravo", updated: "2026-06-01" }),
      note({ title: "Alpha 2", updated: "2026-06-01" }),
      note({ title: "Draft", updated: "2026-12-10", status: "draft" }),
    ];
    expect(titles(notes, "   ")).toEqual(["Zulu", "Alpha 2", "Bravo", "Alpha"]);
    expect(titles(notes, "", 2)).toEqual(["Zulu", "Alpha 2"]);
  });

  it("filters by project and type before ranking", () => {
    const notes = [
      note({ title: "Retry shared", project_key: "_shared", type: "rule" }),
      note({ title: "Retry app", project_key: "github.com/me/app" }),
      note({ title: "Retry other", project_key: "github.com/x/y" }),
    ];
    expect(searchMirrorNotes(notes, { query: "retry", projectKeys: ["_shared", "github.com/me/app"], limit: 10 }).length).toBe(2);
    expect(searchMirrorNotes(notes, { query: "retry", projectKeys: null, type: "rule", limit: 10 }).map((x) => x.title)).toEqual([
      "Retry shared",
    ]);
  });
});
