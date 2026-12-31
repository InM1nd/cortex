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
  | { kind: "quote"; blocks: Block[] }
  | { kind: "rule" }
  | { kind: "table"; align: Align[]; header: string[]; rows: string[][] }
  | { kind: "paragraph"; text: string };

/** List markers may precede a fence (`- ```ts`). */
const FENCE_OPEN = /^(?:\s|[-*+]\s|\d+[.)]\s)*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*))?$/;
/** Directly under a paragraph this line turns it into a heading, as in CommonMark. */
const SETEXT = /^ {0,3}(={2,}|-{2,})\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s*> ?/;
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

const startsOtherBlock = (line: string) => [HEADING, RULE, ITEM, QUOTE].some((pattern) => pattern.test(line)) || openingFence(line) !== null;

/** A soft line break is a space; two trailing spaces or a backslash make a hard one. */
const joinLine = (before: string, line: string) => (/(?: {2}|\\)$/.test(before) ? `${before.replace(/(?: +|\\)$/, "")}\n${line}` : `${before} ${line}`);

interface Line {
  text: string;
  /** Offset in the original source. */
  start: number;
}

/** Small block-level parser: headings, fenced code, nested and task lists, quotes, GFM tables, rules, paragraphs. No HTML blocks. */
export function parseMarkdown(source: string): Block[] {
  const lines: Line[] = [];
  let start = 0;
  for (const raw of source.split("\n")) {
    lines.push({ text: raw.replace(/\r$/, ""), start });
    start += raw.length + 1;
  }
  return parseBlocks(lines, { tasks: 0 });
}

/** `counter` is shared with nested quotes, so task indexes follow the document order. */
function parseBlocks(lines: Line[], counter: { tasks: number }): Block[] {
  const blocks: Block[] = [];
  const textAt = (i: number) => lines[i]?.text;
  let levels: { indent: number; ordered: boolean; count: number }[] = [];
  let paragraph = "";
  const flush = () => {
    if (paragraph) blocks.push({ kind: "paragraph", text: paragraph.trimEnd() });
    paragraph = "";
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = textAt(i) ?? "";

    const fence = openingFence(line);
    if (fence) {
      flush();
      const code: string[] = [];
      // Code inside a list item is indented like its fence; that indent is not part of the code.
      const indent = new RegExp(`^\\s{0,${line.indexOf(fence)}}`);
      // The closer uses the same character and is at least as long; an unclosed fence runs to the end.
      for (i += 1; i < lines.length && !FENCE_CLOSE.exec(textAt(i) ?? "")?.[1]?.startsWith(fence); i += 1) code.push((textAt(i) ?? "").replace(indent, ""));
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

    const setext = paragraph ? SETEXT.exec(line)?.[1] : undefined;
    if (setext) {
      blocks.push({ kind: "heading", level: setext.startsWith("=") ? 1 : 2, text: paragraph.trimEnd() });
      paragraph = "";
      continue;
    }

    const heading = HEADING.exec(line);
    const item = ITEM.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]?.length ?? 1, text: (heading[2] ?? "").trimEnd().replace(/(?:^|\s+)#+$/, "") });
    } else if (RULE.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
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
        task: box ? { index: counter.tasks++, checked: box[1] !== " ", offset: (lines[i]?.start ?? 0) + prefix.length + 1 } : null,
      });
    } else if (QUOTE.test(line)) {
      flush();
      const quoted: Line[] = [];
      for (; i < lines.length; i += 1) {
        const { text, start } = lines[i] ?? { text: "", start: 0 };
        const marker = QUOTE.exec(text)?.[0];
        if (!marker) break;
        quoted.push({ text: text.slice(marker.length), start: start + marker.length });
      }
      i -= 1;
      blocks.push({ kind: "quote", blocks: parseBlocks(quoted, counter) });
    } else if (line.trim() === "") {
      flush();
    } else {
      const text = line.trimStart();
      const list = blocks.at(-1);
      const entry = !paragraph && list?.kind === "list" ? list.items.at(-1) : undefined;
      const afterBlank = textAt(i - 1)?.trim() === "";
      // A wrapped line, or an indented paragraph after a blank line, still belongs to the list item.
      if (entry && !afterBlank) entry.text = joinLine(entry.text, text);
      else if (entry && /^\s{2}/.test(line)) entry.text = `${entry.text.trimEnd()}\n\n${text}`;
      else paragraph = paragraph ? joinLine(paragraph, text) : text;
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
  const find = (blocks: Block[]): Task | null => {
    for (const block of blocks) {
      const task = block.kind === "quote" ? find(block.blocks) : block.kind === "list" ? block.items.find((item) => item.task?.index === taskIndex)?.task : null;
      if (task) return task;
    }
    return null;
  };
  const task = find(parseMarkdown(md));
  return task ? `${md.slice(0, task.offset)}${task.checked ? " " : "x"}${md.slice(task.offset + 1)}` : md;
}

export type Inline =
  | { kind: "text" | "code" | "wikilink"; text: string }
  | { kind: "strong" | "em" | "strike"; children: Inline[] }
  | { kind: "link"; url: string; children: Inline[] };

/** Everything except plain text. The leftmost match wins; at one position the order below decides. */
const TOKEN = new RegExp(
  [
    String.raw`\\(?<escaped>[!-\/:-@\[-\x60\{-~])`,
    "(?<!`)(?<ticks>`+)(?!`)(?<code>[^]*?[^`])\\k<ticks>(?!`)",
    WIKILINK,
    // Link or image: the text may hold code and one level of brackets, the address one level of parentheses and a title.
    String.raw`!?\[(?<linkText>(?:\\[^]|\x60[^\x60]+\x60|\[[^\[\]]*\]|[^\[\]\\\x60])*)\]\(\s*<?(?<url>(?:[^()\s<>]|\([^()\s]*\))*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`,
    String.raw`<(?<autolink>https?:\/\/[^\s<>]+)>`,
    String.raw`(?<![\p{L}\p{N}])(?<bareUrl>https?:\/\/(?:[^\s<>\x60*|~«»“”]|~(?!~))+)`,
    String.raw`(?<br><[bB][rR]\s*\/?>)`,
    String.raw`(?<run>\*+|_+|~+)`,
  ].join("|"),
  "gu",
);

/** A run of `*`, `_` or `~` that may still open emphasis. */
interface Run {
  kind: "run";
  char: string;
  left: number;
  opens: boolean;
  closes: boolean;
}

/** GFM: sentence punctuation and an unbalanced `)` after a bare URL are not part of it. */
function trimUrl(url: string): string {
  let end = url.length;
  let unbalanced = url.split(")").length - url.split("(").length;
  while (/[?!.,:;'"_~…’\]]/.test(url.charAt(end - 1)) || (url[end - 1] === ")" && unbalanced > 0)) {
    if (url[end - 1] === ")") unbalanced -= 1;
    end -= 1;
  }
  return url.slice(0, end);
}

function pushNode<T extends Inline | Run>(out: (T | Inline)[], node: T | Inline): void {
  const last = out.at(-1);
  if (node.kind === "text" && last?.kind === "text") last.text += node.text;
  else if (node.kind !== "text" || node.text) out.push(node);
}

/** Runs that found no partner are ordinary characters. */
function settle(nodes: (Inline | Run)[]): Inline[] {
  const out: Inline[] = [];
  for (const node of nodes) pushNode(out, node.kind === "run" ? { kind: "text", text: node.char.repeat(node.left) } : node);
  return out;
}

/** Stricter than CommonMark: `*` never takes half of `**`, so `**рейтинг A* и *.ts**` stays bold. Longer runs pair with any. */
const canPair = (node: Inline | Run | undefined, run: Run) =>
  node?.kind === "run" && node.char === run.char && (node.left === run.left || node.left > 2 || run.left > 2);

/** Pairs `run` with the nearest openers before it, and keeps the rest as a possible opener. */
function pushRun(out: (Inline | Run)[], run: Run): void {
  while (run.closes && run.left > 0) {
    let at = out.length - 1;
    while (at >= 0 && !canPair(out[at], run)) at -= 1;
    const opener = out[at];
    if (opener?.kind !== "run") break;
    const size = Math.min(opener.left, run.left, 2);
    const children = settle(out.splice(at + 1));
    opener.left -= size;
    run.left -= size;
    if (opener.left === 0) out.pop();
    out.push({ kind: run.char === "~" ? "strike" : size === 2 ? "strong" : "em", children });
  }
  if (run.opens && run.left > 0) out.push(run);
  else pushNode(out, { kind: "text", text: run.char.repeat(run.left) });
}

/**
 * Inline code, bold, italic, strikethrough, links, bare URLs, `[[wikilinks]]`, `<br>` and backslash escapes.
 * Only http(s) links are tappable; other links and images show their text, as in the Mac app.
 */
export function parseInline(source: string, insideLink = false): Inline[] {
  const out: (Inline | Run)[] = [];
  const text = (value: string) => pushNode(out, { kind: "text", text: value });
  let position = 0;
  // `exec`, not `matchAll`: in Hermes the matches of `matchAll` have no `groups`, so all markup stayed raw on the phone.
  // The recursion below shares `TOKEN`, so `lastIndex` is set before every step.
  for (;;) {
    TOKEN.lastIndex = position;
    const match = TOKEN.exec(source);
    if (!match) break;
    text(source.slice(position, match.index));
    position = match.index + match[0].length;
    const g = match.groups ?? {};
    const link = (url: string, children: Inline[]) => {
      if (!insideLink && /^https?:\/\//i.test(url)) out.push({ kind: "link", url, children });
      else for (const child of children) pushNode(out, child);
    };
    if (g.escaped !== undefined) text(g.escaped);
    else if (g.code !== undefined) out.push({ kind: "code", text: g.code.replace(/^ (.*\S.*) $/, "$1") });
    else if (g.slug !== undefined) out.push({ kind: "wikilink", text: g.label?.trim() || g.slug });
    else if (g.url !== undefined) link(g.url, parseInline(g.linkText ?? "", true));
    else if (g.autolink !== undefined) link(g.autolink, [{ kind: "text", text: g.autolink }]);
    else if (g.bareUrl !== undefined) {
      const url = trimUrl(g.bareUrl);
      position = match.index + url.length;
      link(url, [{ kind: "text", text: url }]);
    } else if (g.br !== undefined) text("\n");
    else if (g.run !== undefined) {
      const char = g.run.charAt(0);
      const before = source.charAt(match.index - 1);
      const after = source.charAt(position);
      // Looser than CommonMark: `**Label:**text` is bold here. `_` needs word boundaries, so snake_case is plain text.
      const inWord = (neighbour: string) => char === "_" && /[\p{L}\p{N}]/u.test(neighbour);
      const valid = char !== "~" || g.run.length === 2;
      const opens = valid && /\S/.test(after) && !inWord(before);
      const closes = valid && /\S/.test(before) && !inWord(after);
      pushRun(out, { kind: "run", char, left: g.run.length, opens, closes });
    }
  }
  text(source.slice(position));
  return settle(out);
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
