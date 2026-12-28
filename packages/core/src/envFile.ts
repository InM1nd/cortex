/** Names the line, never its content: it may be part of a secret. */
export class EnvFileError extends Error {
  constructor(line: number, problem: string) {
    super(`line ${line}: ${problem}`);
    this.name = "EnvFileError";
  }
}

const ASSIGNMENT = /[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*/y;
const BLANK = /[ \t]*(?:#[^\n]*)?(?:\n|$)/y;
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" };

/**
 * Parses a `.env` file. Quoted values ('…', "…", `…`) may span lines, and double quotes understand \n, \r,
 * \t, \" and \\. In an unquoted value `#` starts a comment only after a space. `$VAR` is not expanded.
 * Strict on purpose: a line that is not an assignment is an error, because skipping it would lose a variable,
 * and guessing could turn part of a value into a (plaintext) name. The last of repeated names wins.
 */
export function parseEnvFile(source: string): Map<string, string> {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const vars = new Map<string, string>();
  let at = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match) at = pattern.lastIndex;
    return match;
  };
  const fail = (problem: string) => new EnvFileError(text.slice(0, at).split("\n").length, problem);

  while (at < text.length) {
    if (take(BLANK)) continue;
    const name = take(ASSIGNMENT)?.[1];
    if (!name) throw fail("not a NAME=value line");
    const quote = text[at] ?? "";
    let value: string;
    if (quote === '"' || quote === "'" || quote === "`") {
      const quoted = take(quote === '"' ? /"((?:[^"\\]|\\[^])*)"/y : quote === "'" ? /'([^']*)'/y : /`([^`]*)`/y);
      if (!quoted) throw fail("the opening quote is never closed");
      value = quoted[1] ?? "";
      if (quote === '"') value = value.replace(/\\([nrt"\\])/g, (_, char: string) => ESCAPES[char] ?? char);
      if (!take(BLANK)) throw fail("unexpected text after the closing quote");
    } else {
      // `NAME= # comment` is empty: the space before `#` went with the assignment.
      const line = take(/[^\n]*/y)?.[0] ?? "";
      value = (line.startsWith("#") && /[ \t]/.test(text[at - line.length - 1] ?? "") ? "" : line.replace(/[ \t]#.*$/, "")).trim();
      at += 1;
    }
    vars.set(name, value);
  }
  return vars;
}
