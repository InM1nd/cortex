import { describe, expect, it } from "vitest";
import {
  extractWikilinks,
  findWikilinkQuery,
  rankWikilinkTargets,
  resolveWikilinks,
  wikilinkEdit,
  wikilinkInserts,
  wikilinkScore,
  type WikiTarget,
} from "./wikilinks.ts";

const notes: WikiTarget[] = [
  { id: "a", slug: "supabase-rls", title: "Supabase RLS patterns", project_key: "inm1nd/cortex" },
  { id: "b", slug: "rls", title: "RLS", project_key: "_shared" },
  { id: "c", slug: "tauri-global-shortcut", title: "Tauri глобальный хоткей", project_key: "inm1nd/cortex" },
  { id: "d", slug: "rust-errors", title: "Обработка ошибок в Rust", project_key: null },
  { id: "e", slug: "rls", title: "RLS (tandem)", project_key: "inm1nd/tandem" },
];

describe("findWikilinkQuery", () => {
  it("finds the open [[ before the cursor and its replacement range", () => {
    const doc = "See [[supa";
    expect(findWikilinkQuery(doc, doc.length)).toEqual({ from: 4, to: 10, query: "supa" });
  });

  it("swallows auto-closed ]] right after the cursor", () => {
    const doc = "x [[ta]] y";
    expect(findWikilinkQuery(doc, 6)).toEqual({ from: 2, to: 8, query: "ta" });
  });

  it("returns an empty query right after [[", () => {
    expect(findWikilinkQuery("[[", 2)).toEqual({ from: 0, to: 2, query: "" });
  });

  it("ignores closed links, other lines and nested brackets", () => {
    expect(findWikilinkQuery("[[done]] more", 13)).toBeNull();
    expect(findWikilinkQuery("[[open\nnext", 11)).toBeNull();
    expect(findWikilinkQuery("[[a [b", 6)).toBeNull();
    expect(findWikilinkQuery("plain text", 5)).toBeNull();
  });

  it("works on later lines with absolute offsets", () => {
    const doc = "line one\nand [[ru";
    expect(findWikilinkQuery(doc, doc.length)).toEqual({ from: 13, to: doc.length, query: "ru" });
  });
});

describe("ranking", () => {
  it("orders exact > prefix > word prefix > substring > fuzzy", () => {
    expect(wikilinkScore("rls", notes[1]!)).toBe(100);
    expect(wikilinkScore("supa", notes[0]!)).toBe(80);
    expect(wikilinkScore("глоб", notes[2]!)).toBe(60);
    expect(wikilinkScore("errors", notes[3]!)).toBe(50);
    expect(wikilinkScore("tgs", notes[2]!)).toBe(20);
    expect(wikilinkScore("zzz", notes[0]!)).toBeNull();
  });

  it("prefers the current project, then _shared, and excludes the edited note", () => {
    const ranked = rankWikilinkTargets("rls", notes, { project: "inm1nd/tandem", excludeId: "a" });
    expect(ranked.map((n) => n.id)).toEqual(["e", "b"]);
  });

  it("matches Cyrillic titles case-insensitively", () => {
    expect(rankWikilinkTargets("ОБРАБОТКА", notes).map((n) => n.id)).toEqual(["d"]);
  });

  it("returns everything (limited) for an empty query", () => {
    expect(rankWikilinkTargets("", notes, { limit: 2 })).toHaveLength(2);
  });
});

describe("edits and extraction", () => {
  it("replaces the whole [[query]] range with [[slug]]", () => {
    const doc = "x [[ta]] y";
    const query = findWikilinkQuery(doc, 6);
    expect(query).not.toBeNull();
    const edit = wikilinkEdit(query!, notes[2]!);
    const next = doc.slice(0, edit.from) + edit.insert + doc.slice(edit.to);
    expect(next).toBe("x [[tauri-global-shortcut]] y");
  });

  it("extracts unique slugs, including [[slug|label]], while skipping code blocks and inline code", () => {
    const body = "[[rls]] and [[rust-errors|ошибки]] and [[rls]] `[[inline]]`\n```bash\nif [[ -f foo ]]; then echo ok; fi\n```\n```toml\n[[bin]]\n```";
    expect(extractWikilinks(body)).toEqual(["rls", "rust-errors"]);
  });

  it("resolves by project preference and reports unknown slugs", () => {
    const { resolved, unresolved } = resolveWikilinks(["rls", "nope", "supabase-rls"], notes, "inm1nd/tandem", "a");
    expect(resolved.map((n) => n.id)).toEqual(["e"]);
    expect(unresolved).toEqual(["nope", "supabase-rls"]);
  });

  it("creates relates links only for new targets", () => {
    const rows = wikilinkInserts("a", [notes[1]!, notes[2]!, notes[1]!], [{ from_id: "a", to_id: "b", kind: "relates" }]);
    expect(rows).toEqual([{ from_id: "a", to_id: "c", kind: "relates", created_by: "user", confirmed: true, reason: "wikilink" }]);
  });
});
