import { describe, expect, it } from "vitest";
import { extractWikilinks, resolveWikilinkSlugs } from "./wikilinks.ts";

describe("extractWikilinks", () => {
  it("returns unique slugs in order, including [[slug|label]]", () => {
    expect(extractWikilinks("[[rls]] and [[rust-errors|ошибки]], [[ rls ]] again\n- [[outbox|Outbox [1]]] [[last]]")).toEqual([
      "rls",
      "rust-errors",
      "last",
    ]);
  });

  it("ignores bash tests, empty links and links broken across lines", () => {
    expect(extractWikilinks("if [[ -f foo ]]; then\n[[ $x == y ]] [[]] [[ ]] [[|label]] [[ bad\n]] [[good]]")).toEqual(["good"]);
  });

  it("skips fenced code blocks: bash, TOML, tildes, lists and quotes", () => {
    const body = [
      "[[before]]",
      "```bash",
      "if [[ -f foo ]]; then echo [[nope]]; fi",
      "",
      "[[still-code]]",
      "```",
      "[[between]]",
      "~~~toml",
      "[[bin]]",
      "```",
      "[[also-code]]",
      "~~~",
      "- item",
      "  ```toml",
      "  [[dependencies]]",
      "  ```",
      "- ```toml",
      "  [[package]]",
      "  ```",
      "> ```",
      "> [[quoted-code]]",
      "> ```",
      "[[after]]",
    ].join("\n");
    expect(extractWikilinks(body)).toEqual(["before", "between", "after"]);
  });

  it("closes a fence only with the same character and at least the same length", () => {
    expect(extractWikilinks("````md\n```toml\n[[bin]]\n```\n[[inner]]\n````\n[[out]]")).toEqual(["out"]);
    expect(extractWikilinks("```\n``` not a closer\n[[in]]\n```\n[[out]]")).toEqual(["out"]);
  });

  it("treats an unclosed fence as code to the end and handles CRLF", () => {
    expect(extractWikilinks("[[a]]\r\n```\r\n[[b]]\r\n```\r\n[[c]]\r\n~~~\r\n[[d]]")).toEqual(["a", "c"]);
  });

  it("skips inline code spans of any backtick length", () => {
    expect(extractWikilinks("Use `[[slug]]` or ``[[a]] ` [[b]]`` but [[real]]")).toEqual(["real"]);
    expect(extractWikilinks("`multi\nline [[code]]` [[real]]")).toEqual(["real"]);
    expect(extractWikilinks("inline ```[[x]]``` then [[y]]")).toEqual(["y"]);
    expect(extractWikilinks("```[[x]]```\n[[y]]")).toEqual(["y"]);
  });

  it("does not let a stray backtick swallow the next paragraph", () => {
    expect(extractWikilinks("a stray ` here [[one]]\n\nanother ` there [[two]]")).toEqual(["one", "two"]);
  });
});

describe("resolveWikilinkSlugs", () => {
  const note = (id: string, slug: string, project_key: string | null) => ({ id, slug, project_key });
  const candidates = [
    note("1", "retry", "app"),
    note("2", "retry", "_shared"),
    note("3", "retry", "other"),
    note("4", "outbox", "_shared"),
    note("5", "outbox", "other"),
    note("6", "unique", "other"),
    note("7", "twice", "other"),
    note("8", "twice", "third"),
    note("9", "loose", null),
  ];
  const ids = (slugs: string[], project: string | null, self?: string) => {
    const { resolved, unresolved } = resolveWikilinkSlugs(slugs, candidates, project, self);
    return [resolved.map((r) => r.id), unresolved];
  };

  it("prefers the own project, then _shared, then a single candidate elsewhere", () => {
    expect(ids(["retry", "outbox", "unique"], "app")).toEqual([["1", "4", "6"], []]);
    expect(ids(["loose"], null)).toEqual([["9"], []]);
  });

  it("leaves ambiguous and unknown slugs unresolved", () => {
    expect(ids(["twice", "missing"], "app")).toEqual([[], ["twice", "missing"]]);
  });

  it("never resolves to the note itself", () => {
    expect(ids(["retry"], "app", "1")).toEqual([["2"], []]);
    expect(ids(["unique"], "other", "6")).toEqual([[], ["unique"]]);
  });
});
