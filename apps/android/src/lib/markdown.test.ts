import { describe, expect, it } from "vitest";
import { inlineText, parseInline, parseMarkdown, saveLatestBody, splitTableRow, toggleMarkdownTask, type Block, type ListItem } from "./markdown";

const items = (md: string): ListItem[] => parseMarkdown(md).flatMap((block) => (block.kind === "list" ? block.items : []));
const tasks = (md: string) => items(md).flatMap((item) => (item.task ? [[item.text, item.task.checked]] : []));
const table = (md: string) => parseMarkdown(md).find((block): block is Extract<Block, { kind: "table" }> => block.kind === "table");
const kinds = (md: string) => parseMarkdown(md).map((block) => block.kind);

describe("task lists", () => {
  it("reads every marker, state and nesting level", () => {
    const md = "- [ ] a\n  - [x] b\n    * [X] c\n+ [ ] d\n1. [x] e\n- plain";
    expect(tasks(md)).toEqual([["a", false], ["b", true], ["c", true], ["d", false], ["e", true]]);
    expect(items(md).map((item) => item.depth)).toEqual([0, 1, 2, 0, 0, 0]);
    expect(items(md).map((item) => item.task?.index)).toEqual([0, 1, 2, 3, 4, undefined]);
  });

  it("leaves links, malformed boxes and quotes alone", () => {
    expect(tasks("- [x](https://a.b)\n- []\n- [y] no\n- [ ]no\n[ ] no\n> - [ ] quoted")).toEqual([]);
  });

  it("accepts an empty task", () => {
    expect(tasks("- [ ]\n- [x] ")).toEqual([["", false], ["", true]]);
  });
});

describe("toggleMarkdownTask", () => {
  it("flips only the task at the index, both ways", () => {
    const md = "- [ ] a\n- [x] b\n- [X] c";
    expect(toggleMarkdownTask(md, 0)).toBe("- [x] a\n- [x] b\n- [X] c");
    expect(toggleMarkdownTask(md, 1)).toBe("- [ ] a\n- [ ] b\n- [X] c");
    expect(toggleMarkdownTask(md, 2)).toBe("- [ ] a\n- [x] b\n- [ ] c");
  });

  it("returns the source for an unknown index", () => {
    for (const index of [-1, 1, 0.5, Number.NaN]) expect(toggleMarkdownTask("- [ ] a", index)).toBe("- [ ] a");
  });

  it("does not count boxes in fenced code", () => {
    const md = [
      "```md", "- [ ] code", "```", "- [ ] one",
      "~~~", "- [ ] code", "```", "- [ ] code", "~~~", "- [ ] two",
      "````", "```", "- [ ] code", "```", "````", "- [ ] three",
      "- ```", "  - [ ] code", "  ```", "- [ ] four",
      "```", "- [ ] unclosed",
    ].join("\n");
    expect(tasks(md).map(([text]) => text)).toEqual(["one", "two", "three", "four"]);
    expect(toggleMarkdownTask(md, 3)).toBe(md.replace("- [ ] four", "- [x] four"));
    expect(toggleMarkdownTask(md, 4)).toBe(md);
  });

  it("keeps CRLF, tabs, spacing and other text byte for byte", () => {
    const md = "# T\r\n\r\n- [ ] a [ ]  \r\n\t-   [ ] b\r\n\r\n| x | y |\r\n|---|---|\r\n| [ ] | - [ ] |\r\n\r\n* [x] c\r\n";
    expect(toggleMarkdownTask(md, 1)).toBe(md.replace("[ ] b", "[x] b"));
    expect(toggleMarkdownTask(md, 2)).toBe(md.replace("[x] c", "[ ] c"));
  });

  it("agrees with the rendered index for every task", () => {
    const md = "- [ ] a\n\n```\n- [ ] no\n```\n\n| h | i |\n|--|--|\n| - [ ] no | b |\n- [x] b\n   1. [ ] c\n\ntext\n- [ ] d";
    const before = tasks(md);
    expect(before).toHaveLength(4);
    before.forEach((_, index) => {
      const after = tasks(toggleMarkdownTask(md, index));
      expect(after).toEqual(before.map(([text, checked], n) => [text, n === index ? !checked : checked]));
    });
  });
});

describe("tables", () => {
  it("reads alignment, with or without outer pipes", () => {
    const expected = { kind: "table", align: ["left", "center", "right", "left"], header: ["A", "B", "C", "D"], rows: [["1", "2", "3", "4"]] };
    expect(parseMarkdown("| A | B | C | D |\n| --- | :---: | ---: | :-- |\n| 1 | 2 | 3 | 4 |")).toEqual([expected]);
    expect(parseMarkdown("A | B | C | D\n--- | :-: | -: | :-\n1 | 2 | 3 | 4")).toEqual([expected]);
  });

  it("splits on real separators only", () => {
    expect(splitTableRow("| a \\| b | `x \\| y` | [[slug|label]] | [[s\\|l]] |")).toEqual(["a | b", "`x | y`", "[[slug|label]]", "[[s|l]]"]);
    expect(splitTableRow("| a || b")).toEqual(["a", "", "b"]);
    expect(splitTableRow("| a | b \\|")).toEqual(["a", "b |"]);
    expect(splitTableRow("| \\*a\\* |")).toEqual(["\\*a\\*"]);
  });

  it("pads short rows and drops extra cells", () => {
    expect(table("| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |")?.rows).toEqual([["1", ""], ["1", "2"]]);
  });

  it("needs a delimiter row with the same number of cells", () => {
    expect(kinds("a | b\nc | d")).toEqual(["paragraph"]);
    expect(kinds("| a | b |\n| --- |")).toEqual(["paragraph"]);
    expect(kinds("| a | b |\n| --- | x |")).toEqual(["paragraph"]);
    expect(kinds("cat a | wc\n---")).toEqual(["paragraph"]);
  });

  it("does not look inside fenced code", () => {
    expect(parseMarkdown("```\n| a | b |\n|---|---|\n```")).toEqual([{ kind: "code", text: "| a | b |\n|---|---|" }]);
  });

  it("sits between other blocks and allows no body rows", () => {
    expect(kinds("intro\n| a | b |\n|---|---|\n| 1 | 2 |\n- item\n\n| a |\n|---|\n\nend")).toEqual(["paragraph", "table", "list", "table", "paragraph"]);
    expect(kinds("| a | b |\n|---|---|\n| 1 | 2 |\n## next\n> q")).toEqual(["table", "heading", "quote"]);
  });
});

describe("other blocks", () => {
  it("still parses headings, code, lists, quotes and paragraphs", () => {
    expect(parseMarkdown("## H\ntwo\nlines\n\n> q\n```ts\nx\n```\n- a\n- b")).toEqual([
      { kind: "heading", level: 2, text: "H" },
      { kind: "paragraph", text: "two lines" },
      { kind: "quote", text: "q" },
      { kind: "code", text: "x" },
      { kind: "list", items: ["a", "b"].map((text) => ({ text, depth: 0, number: null, task: null })) },
    ]);
  });

  it("keeps counting an ordered list across nested bullets and loose items", () => {
    expect(items("1. a\n   - x\n1. b\n\n1. c").map((item) => [item.number, item.depth])).toEqual([[1, 0], [null, 1], [2, 0], [3, 0]]);
    expect(items("3. a\n4. b").map((item) => item.number)).toEqual([3, 4]);
    expect(kinds("- a\n\n1. b")).toEqual(["list", "list"]);
  });
});

describe("inline", () => {
  const text = (value: string) => ({ kind: "text", text: value });

  it("parses nested emphasis, code, links and wikilinks", () => {
    expect(parseInline("**b *i*** `c` [t](https://a.b) [[slug]] [[slug|Label]] _Empty_")).toEqual([
      { kind: "strong", children: [text("b "), { kind: "em", children: [text("i")] }] },
      text(" "),
      { kind: "code", text: "c" },
      text(" "),
      { kind: "link", url: "https://a.b", children: [text("t")] },
      text(" "),
      { kind: "wikilink", text: "slug" },
      text(" "),
      { kind: "wikilink", text: "Label" },
      text(" "),
      { kind: "em", children: [text("Empty")] },
    ]);
  });

  it("leaves identifiers, maths, globs, unsafe links and shell tests as text", () => {
    for (const plain of ["snake_case_name", "имя_поля_тут", "2 * 3 * 4", "*.ts and *.js", "[x](javascript:alert)", "[[ -f foo ]]", "** a **", "a ` b"]) {
      expect(parseInline(plain)).toEqual([text(plain)]);
    }
  });

  it("lets code win over emphasis and honours escapes", () => {
    expect(parseInline("`**a**` ``x ` y``")).toEqual([{ kind: "code", text: "**a**" }, text(" "), { kind: "code", text: "x ` y" }]);
    expect(parseInline("**a `**` b**")).toEqual([{ kind: "strong", children: [text("a "), { kind: "code", text: "**" }, text(" b")] }]);
    expect(parseInline("\\*a\\*")).toEqual([text("*a*")]);
  });

  it("strips markup for labels", () => {
    expect(inlineText("**Do** [it](https://a.b) `now` [[x|y]]")).toBe("Do it now y");
  });
});

describe("saveLatestBody", () => {
  it("sends one request at a time on the returned version and coalesces taps", async () => {
    let body = "- [x] a\n- [ ] b\n- [ ] c";
    const sent: [number, string][] = [];
    const saved: number[] = [];
    const ok = await saveLatestBody(
      { version: 1, body_md: "- [ ] a\n- [ ] b\n- [ ] c" },
      () => body,
      async (note, next) => {
        sent.push([note.version, next]);
        if (sent.length === 1) body = toggleMarkdownTask(toggleMarkdownTask(body, 1), 2);
        return { version: note.version + 1, body_md: next.trimEnd() };
      },
      (note) => saved.push(note.version),
    );
    expect(ok).toBe(true);
    expect(sent).toEqual([[1, "- [x] a\n- [ ] b\n- [ ] c"], [2, "- [x] a\n- [x] b\n- [x] c"]]);
    expect(saved).toEqual([2, 3]);
  });

  it("stops on a version conflict", async () => {
    expect(await saveLatestBody({ body_md: "a" }, () => "b", async () => null, () => expect.unreachable())).toBe(false);
  });
});
