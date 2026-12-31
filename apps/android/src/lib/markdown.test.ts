import { describe, expect, it, vi } from "vitest";
import { inlineText, parseInline, parseMarkdown, saveLatestBody, splitTableRow, toggleMarkdownTask, type Block, type Inline, type ListItem } from "./markdown";

const items = (md: string): ListItem[] => parseMarkdown(md).flatMap((block) => (block.kind === "list" ? block.items : []));
const tasks = (md: string) => items(md).flatMap((item) => (item.task ? [[item.text, item.task.checked]] : []));
const table = (md: string) => parseMarkdown(md).find((block): block is Extract<Block, { kind: "table" }> => block.kind === "table");
/** Compact inline tree: `<strong>b <em>i</em></strong>`. */
const html = (source: string): string => {
  const render = (nodes: Inline[]): string =>
    nodes.map((node) => (node.kind === "text" ? node.text : `<${node.kind}${node.kind === "link" ? ` ${node.url}` : ""}>${"text" in node ? node.text : render(node.children)}</${node.kind}>`)).join("");
  return render(parseInline(source));
};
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
    expect(kinds("cat a | wc\n---")).toEqual(["heading"]);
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
      { kind: "quote", blocks: [{ kind: "paragraph", text: "q" }] },
      { kind: "code", text: "x" },
      { kind: "list", items: ["a", "b"].map((text) => ({ text, depth: 0, number: null, task: null })) },
    ]);
  });

  it("keeps counting an ordered list across nested bullets and loose items", () => {
    expect(items("1. a\n   - x\n1. b\n\n1. c").map((item) => [item.number, item.depth])).toEqual([[1, 0], [null, 1], [2, 0], [3, 0]]);
    expect(items("3. a\n4. b").map((item) => item.number)).toEqual([3, 4]);
    expect(kinds("- a\n\n1. b")).toEqual(["list", "list"]);
  });

  it("tells rules, setext headings, bullets and bold apart", () => {
    expect(kinds("a\n\n---\n\n***\n___\n- - -\n* a\n**b** c\n- x\n---")).toEqual(["paragraph", "rule", "rule", "rule", "rule", "list", "rule"]);
    expect(parseMarkdown("One\n===\nTwo\n---")).toEqual([{ kind: "heading", level: 1, text: "One" }, { kind: "heading", level: 2, text: "Two" }]);
  });

  it("strips the closing marks of a heading but keeps C#", () => {
    expect(parseMarkdown("  ## **Итог** ##\n# C#\n###")).toEqual([
      { kind: "heading", level: 2, text: "**Итог**" },
      { kind: "heading", level: 1, text: "C#" },
      { kind: "heading", level: 3, text: "" },
    ]);
    expect(kinds("#тег")).toEqual(["paragraph"]);
  });

  it("keeps a multi-line quote together, with the blocks inside it", () => {
    expect(parseMarkdown("> **Важно**\n> дальше\n>\n> - a\n>> b\n\nend")).toEqual([
      {
        kind: "quote",
        blocks: [
          { kind: "paragraph", text: "**Важно** дальше" },
          { kind: "list", items: [{ text: "a", depth: 0, number: null, task: null }] },
          { kind: "quote", blocks: [{ kind: "paragraph", text: "b" }] },
        ],
      },
      { kind: "paragraph", text: "end" },
    ]);
  });

  it("toggles tasks inside quotes by document order", () => {
    const md = "- [ ] a\r\n\r\n> - [ ] b\r\n> > - [x] c\r\n\r\n- [ ] d";
    expect(toggleMarkdownTask(md, 1)).toBe(md.replace("[ ] b", "[x] b"));
    expect(toggleMarkdownTask(md, 2)).toBe(md.replace("[x] c", "[ ] c"));
    expect(toggleMarkdownTask(md, 3)).toBe(md.replace("[ ] d", "[x] d"));
  });

  it("joins wrapped lines, so bold may span them, and keeps hard breaks", () => {
    expect(parseMarkdown("**one\ntwo** three  \nfour\\\nfive")).toEqual([{ kind: "paragraph", text: "**one two** three\nfour\nfive" }]);
    expect(items("- **one\n  two**\n\n  more\n1. x").map((item) => item.text)).toEqual(["**one two**\n\nmore", "x"]);
    expect(kinds("- a\n\nafter")).toEqual(["list", "paragraph"]);
  });

  it("removes the list indent from fenced code only", () => {
    expect(parseMarkdown("1. a\n   ```sh\n   x\n     y\n z\n   ```").at(-1)).toEqual({ kind: "code", text: "x\n  y\nz" });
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
    for (const plain of ["snake_case_name", "имя_поля_тут", "2 * 3 * 4", "*.ts and *.js", "[[ -f foo ]]", "** a **", "a ` b"]) {
      expect(parseInline(plain)).toEqual([text(plain)]);
    }
  });

  it("lets code win over emphasis and honours escapes", () => {
    expect(parseInline("`**a**` ``x ` y``")).toEqual([{ kind: "code", text: "**a**" }, text(" "), { kind: "code", text: "x ` y" }]);
    expect(parseInline("**a `**` b**")).toEqual([{ kind: "strong", children: [text("a "), { kind: "code", text: "**" }, text(" b")] }]);
    expect(parseInline("\\*a\\*")).toEqual([text("*a*")]);
  });

  it("does not depend on the groups of matchAll, which Hermes leaves undefined", () => {
    const original = String.prototype.matchAll;
    const spy = vi.spyOn(String.prototype, "matchAll").mockImplementation(function* (this: string, pattern: RegExp) {
      for (const match of original.call(this, pattern)) yield Object.assign(match, { groups: undefined });
    } as typeof original);
    try {
      expect(html("**Вопрос.** `код` [t](https://a.b) [[slug]]")).toBe("<strong>Вопрос.</strong> <code>код</code> <link https://a.b>t</link> <wikilink>slug</wikilink>");
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    ["**`code`**", "<strong><code>code</code></strong>"],
    ["**жирный с `кодом` внутри**", "<strong>жирный с <code>кодом</code> внутри</strong>"],
    ["**жирный и *курсив***", "<strong>жирный и <em>курсив</em></strong>"],
    ["***курсив* и жирный**", "<strong><em>курсив</em> и жирный</strong>"],
    ["*курсив **и жирный***", "<em>курсив <strong>и жирный</strong></em>"],
    ["***всё*** ___всё___", "<em><strong>всё</strong></em> <em><strong>всё</strong></em>"],
    ["**[ссылка](https://a.b)**", "<strong><link https://a.b>ссылка</link></strong>"],
    ["**[[слаг|Имя]]**", "<strong><wikilink>Имя</wikilink></strong>"],
    ["«**слово**» (**слово**) до-**слово**-после", "«<strong>слово</strong>» (<strong>слово</strong>) до-<strong>слово</strong>-после"],
    ["**Открыть:** да", "<strong>Открыть:</strong> да"],
    ["**Открыть:**да, **«Имя»**а", "<strong>Открыть:</strong>да, <strong>«Имя»</strong>а"],
    ["**a**, **b**. **c**! 😀**d**😀", "<strong>a</strong>, <strong>b</strong>. <strong>c</strong>! 😀<strong>d</strong>😀"],
    ["2 * 3, *.ts, **b** и *к*", "2 * 3, *.ts, <strong>b</strong> и <em>к</em>"],
    ["**рейтинг A* и *.ts**", "<strong>рейтинг A* и *.ts</strong>"],
    ["__жирный__ имя_поля __init", "<strong>жирный</strong> имя_поля __init"],
    ["~~нет **да**~~ от ~5 до ~10", "<strike>нет <strong>да</strong></strike> от ~5 до ~10"],
    ["**a ` b**", "<strong>a ` b</strong>"],
    ["**a\nb**", "<strong>a\nb</strong>"],
    ["**не закрыт и `код`", "**не закрыт и <code>код</code>"],
    ["Неделя ______ · Тема ______", "Неделя ______ · Тема ______"],
    ["use xoshiro128** there, or A* here", "use xoshiro128** there, or A* here"],
  ])("renders emphasis in %s", (source, expected) => {
    expect(html(source)).toBe(expected);
  });

  it.each([
    ["[**b** и `c`](https://a.b/x_(y) \"t\")", "<link https://a.b/x_(y)><strong>b</strong> и <code>c</code></link>"],
    ["[a [b]](https://a.b)", "<link https://a.b>a [b]</link>"],
    ["**Код:** https://a.b/c_d_e?x=1, далее", "<strong>Код:</strong> <link https://a.b/c_d_e?x=1>https://a.b/c_d_e?x=1</link>, далее"],
    ["(https://a.b/x_(y)). **https://a.b** «https://a.b»", "(<link https://a.b/x_(y)>https://a.b/x_(y)</link>). <strong><link https://a.b>https://a.b</link></strong> «<link https://a.b>https://a.b</link>»"],
    ["<https://a.b> [https://a.b](https://c.d)", "<link https://a.b>https://a.b</link> <link https://c.d>https://a.b</link>"],
    ["![схема](https://a.b/i.png) ![файл](i.png)", "<link https://a.b/i.png>схема</link> файл"],
    ["[Shared](_shared/_index.md) [x](javascript:alert) [y](#z)", "Shared x y"],
    ["`https://a.b` a<br>b <path>", "<code>https://a.b</code> a\nb <path>"],
  ])("renders links in %s", (source, expected) => {
    expect(html(source)).toBe(expected);
  });

  it("finds bold in every kind of block", () => {
    const md = "# **b**\n> **b**\n\n- **b**\n- [ ] **b**\n1. **b**\n\n| **b** |\n|---|\n| **b** |\n\n**b**";
    const texts = (blocks: Block[]): string[] =>
      blocks.flatMap((block) => {
        if (block.kind === "quote") return texts(block.blocks);
        if (block.kind === "list") return block.items.map((item) => item.text);
        if (block.kind === "table") return [...block.header, ...block.rows.flat()];
        return "text" in block ? [block.text] : [];
      });
    expect(texts(parseMarkdown(md)).map(html)).toEqual(Array(8).fill("<strong>b</strong>"));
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
