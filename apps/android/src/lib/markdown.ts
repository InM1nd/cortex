/** Pure Markdown parsing for `components/Markdown.tsx`; no React Native imports, so Vitest can run it. */

export type Align = "left" | "center" | "right";

export interface Task {
  /** Position among all tasks of the document: the `taskIndex` of `toggleMarkdownTask`. */
  index: number;
  checked: boolean;
  /** Offset of the character between the brackets in the original source. */
  offset: number;
}

export interface ListItem {
  text: string;
  depth: number;
  /** Number of an ordered item, null for a bullet. */
  number: number | null;
  task: Task | null;
}

export type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; text: string }
  | { kind: "list"; items: ListItem[] }
  | { kind: "quote"; text: string }
  | { kind: "table"; align: Align[]; header: string[]; rows: string[][] }
  | { kind: "paragraph"; text: string };

/** List markers may precede a fence (`- ```ts`). */
const FENCE_OPEN = /^(?:\s|[-*+]\s|\d+[.)]\s)*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const ITEM = /^((\s*)(?:[-*+]|(\d+)[.)])\s+)(.*)$/;
/** Whitespace after `]` keeps the link `- [x](url)` a link. */
const TASK = /^\[([ xX])\](?:\s+|$)/;
/** Same slug rule as `extractWikilinks` in @cortex/core. */
const WIKILINK = String.raw`\[\[[ \t]*(?<slug>[^\[\]\|\s\x60]+)[ \t]*(?:\|(?<label>[^\[\]\n]*))?\]\]`;

function openingFence(line: string): string | null {
  const match = FENCE_OPEN.exec(line);
  const marker = match?.[1];
  // A backtick in the info string means inline code: ```like this```.
  if (!marker || (marker.startsWith("`") && match[2]?.includes("`"))) return null;
  return marker;
}

/** GFM cells: outer pipes are optional, `\|` is a literal pipe, and `[[slug|label]]` stays in one cell. */
export function splitTableRow(line: string): string[] {
  const row = line.trim().replace(/^\|/, "");
  const wikilink = new RegExp(WIKILINK, "y");
  const cells: string[] = [];
  let cell = "";
  let closed = false;
  for (let i = 0; i < row.length; i += 1) {
    wikilink.lastIndex = i;
    const link = row[i] === "[" ? wikilink.exec(row)?.[0] : undefined;
    closed = false;
    if (link) {
      cell += link.replace(/\\\|/g, "|");
      i += link.length - 1;
    } else if (row[i] === "\\" && i + 1 < row.length) {
      cell += row[i + 1] === "|" ? "|" : row.slice(i, i + 2);
      i += 1;
    } else if (row[i] === "|") {
      cells.push(cell.trim());
      cell = "";
      closed = true;
    } else {
      cell += row[i];
    }
  }
  if (!closed) cells.push(cell.trim());
  return cells;
}

/** Column alignments when `header` and `delimiter` open a GFM table, else null. */
function tableAlign(header: string, delimiter: string | undefined): Align[] | null {
  if (!header.includes("|") || !delimiter?.includes("|")) return null;
  const cells = splitTableRow(delimiter);
  if (!cells.every((cell) => /^:?-+:?$/.test(cell)) || splitTableRow(header).length !== cells.length) return null;
  return cells.map((cell) => (cell.endsWith(":") ? (cell.startsWith(":") ? "center" : "right") : "left"));
}

const startsOtherBlock = (line: string) => HEADING.test(line) || ITEM.test(line) || line.startsWith(">") || openingFence(line) !== null;

/** Small block-level parser: headings, fenced code, nested and task lists, quotes, GFM tables, paragraphs. No HTML, no images. */
export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  const lines: { text: string; start: number }[] = [];
  let start = 0;
  for (const raw of source.split("\n")) {
    lines.push({ text: raw.replace(/\r$/, ""), start });
    start += raw.length + 1;
  }
  const textAt = (i: number) => lines[i]?.text;

  let tasks = 0;
  let levels: { indent: number; ordered: boolean; count: number }[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = textAt(i) ?? "";

    const fence = openingFence(line);
    if (fence) {
      flush();
      const code: string[] = [];
      // The closer uses the same character and is at least as long; an unclosed fence runs to the end.
      for (i += 1; i < lines.length && !FENCE_CLOSE.exec(textAt(i) ?? "")?.[1]?.startsWith(fence); i += 1) code.push(textAt(i) ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }

    const align = startsOtherBlock(line) ? null : tableAlign(line, textAt(i + 1));
    if (align) {
      flush();
      const rows: string[][] = [];
      for (i += 2; i < lines.length; i += 1) {
        const row = textAt(i) ?? "";
        if (row.trim() === "" || startsOtherBlock(row)) break;
        const cells = splitTableRow(row);
        rows.push(align.map((_, column) => cells[column] ?? ""));
      }
      i -= 1;
      blocks.push({ kind: "table", align, header: splitTableRow(line), rows });
      continue;
    }

    const heading = HEADING.exec(line);
    const item = ITEM.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]?.length ?? 1, text: heading[2] ?? "" });
    } else if (item) {
      flush();
      const [, prefix = "", space = "", digits, content = ""] = item;
      const ordered = digits !== undefined;
      const indent = space.replace(/\t/g, "    ").length;
      let list = blocks.at(-1);
      if (list?.kind !== "list") levels = [];
      while (levels.length > 0 && indent < (levels.at(-1)?.indent ?? 0)) levels.pop();
      let level = levels.at(-1);
      if (!level || indent >= level.indent + 2) {
        level = { indent, ordered, count: Number(digits ?? 1) };
        levels.push(level);
      } else if (level.ordered !== ordered) {
        level.ordered = ordered;
        level.count = Number(digits ?? 1);
        // Bullets directly after numbers at the top level are a separate list.
        if (levels.length === 1) list = undefined;
      } else {
        level.count += 1;
      }
      if (list?.kind !== "list") {
        list = { kind: "list", items: [] };
        blocks.push(list);
      }
      const box = TASK.exec(content);
      list.items.push({
        text: box ? content.slice(box[0].length) : content,
        depth: levels.length - 1,
        number: ordered ? level.count : null,
        task: box ? { index: tasks++, checked: box[1] !== " ", offset: (lines[i]?.start ?? 0) + prefix.length + 1 } : null,
      });
    } else if (line.startsWith(">")) {
      flush();
      blocks.push({ kind: "quote", text: line.replace(/^>\s?/, "") });
    } else if (line.trim() === "") {
      flush();
    } else {
      paragraph.push(line.trim());
    }
  }
  flush();
  return blocks;
}

/**
 * Flips `[ ]` / `[x]` of the nth task and leaves every other character alone. Uses the parser's own
 * offsets, so the index always means the checkbox on screen. An unknown index returns `md` unchanged.
 */
export function toggleMarkdownTask(md: string, taskIndex: number): string {
  for (const block of parseMarkdown(md)) {
    if (block.kind !== "list") continue;
    const task = block.items.find((item) => item.task?.index === taskIndex)?.task;
    if (task) return `${md.slice(0, task.offset)}${task.checked ? " " : "x"}${md.slice(task.offset + 1)}`;
  }
  return md;
}

export type Inline =
  | { kind: "text" | "code" | "wikilink"; text: string }
  | { kind: "strong" | "em"; children: Inline[] }
  | { kind: "link"; url: string; children: Inline[] };

/** Emphasis content: code spans are atomic, so a `*` inside one never closes it. */
const SPAN = "(?:`[^`]+`|[^`])*?";
/** Leftmost match wins; at one position the order below decides. `_` needs word boundaries, so snake_case is plain text. */
const INLINE = new RegExp(
  [
    String.raw`\\(?<escaped>[!-\/:-@\[-\x60\{-~])`,
    "(?<!`)(?<ticks>`+)(?!`)(?<code>[^]*?[^`])\\k<ticks>(?!`)",
    WIKILINK,
    String.raw`\[(?<linkText>[^\]]+)\]\((?<url>https?:\/\/[^\)\s]+)\)`,
    String.raw`\*\*(?!\s)(?<strong>${SPAN})(?<!\s)\*\*(?!\*)`,
    String.raw`(?<![\p{L}\p{N}_])__(?!\s)(?<strongUnderscore>${SPAN})(?<!\s)__(?![\p{L}\p{N}_])`,
    String.raw`\*(?![\s*])(?<em>${SPAN})(?<![\s*])\*(?!\*)`,
    String.raw`(?<![\p{L}\p{N}_])_(?![\s_])(?<emUnderscore>${SPAN})(?<![\s_])_(?![\p{L}\p{N}_])`,
  ].join("|"),
  "gu",
);

/** Inline code, bold, italic, http(s) links, `[[wikilinks]]` and backslash escapes. Other link schemes stay plain text. */
export function parseInline(source: string): Inline[] {
  const out: Inline[] = [];
  const text = (value: string) => {
    const last = out.at(-1);
    if (last?.kind === "text") last.text += value;
    else if (value) out.push({ kind: "text", text: value });
  };
  let position = 0;
  for (const match of source.matchAll(INLINE)) {
    text(source.slice(position, match.index));
    position = match.index + match[0].length;
    const g = match.groups ?? {};
    const strong = g.strong ?? g.strongUnderscore;
    const em = g.em ?? g.emUnderscore;
    if (g.escaped !== undefined) text(g.escaped);
    else if (g.code !== undefined) out.push({ kind: "code", text: g.code });
    else if (g.slug !== undefined) out.push({ kind: "wikilink", text: g.label?.trim() || g.slug });
    else if (g.url !== undefined) out.push({ kind: "link", url: g.url, children: parseInline(g.linkText ?? "") });
    else if (strong) out.push({ kind: "strong", children: parseInline(strong) });
    else if (em) out.push({ kind: "em", children: parseInline(em) });
    else text(match[0]);
  }
  text(source.slice(position));
  return out;
}

/** What the reader sees, without markup: column sizing and accessibility labels. */
export function inlineText(source: string): string {
  const flatten = (nodes: Inline[]): string => nodes.map((node) => ("text" in node ? node.text : flatten(node.children))).join("");
  return flatten(parseInline(source));
}

/**
 * Saves an optimistically edited body, one request at a time: taps made while a request is in flight
 * go out together in the next one, on top of the version just returned. False means a version conflict.
 */
export async function saveLatestBody<N extends { body_md: string }>(
  note: N,
  latest: () => string,
  update: (note: N, body: string) => Promise<N | null>,
  onSaved: (note: N) => void,
): Promise<boolean> {
  let current = note;
  // Compares with what was sent, not with the reply, so a server that normalizes text cannot cause a loop.
  let sent = note.body_md;
  while (latest() !== sent) {
    sent = latest();
    const updated = await update(current, sent);
    if (!updated) return false;
    current = updated;
    onSaved(updated);
  }
  return true;
}
