import { describe, expect, it } from "vitest";
import { parseEnvFile } from "./envFile.ts";

const parse = (source: string) => Object.fromEntries(parseEnvFile(source));

describe("parseEnvFile", () => {
  it("reads plain, exported, empty and spaced assignments, and skips blanks and comments", () => {
    expect(parse("﻿# comment\n\nA=1\n  export B = two words  \nC=\n# A=9\nD=last")).toEqual({ A: "1", B: "two words", C: "", D: "last" });
    expect(parse("")).toEqual({});
    expect(parse("A=1\nA=2")).toEqual({ A: "2" });
  });

  it("keeps = and # inside values and strips a comment only after a space", () => {
    expect(parse("URL=postgres://h/db?a=b&c=d==\nP=ab#cd\nQ=ab #cd\nE= # nothing\nF=#hash\nG=\"a # b\" # note")).toEqual({
      URL: "postgres://h/db?a=b&c=d==",
      P: "ab#cd",
      Q: "ab",
      E: "",
      F: "#hash",
      G: "a # b",
    });
  });

  it("handles quotes and escapes", () => {
    expect(parse(String.raw`S='it is $HOME \n'
D="say \"hi\"\tC:\\new\nline \$x"
B=${"`"}it's "both"${"`"}
E=""`)).toEqual({ S: String.raw`it is $HOME \n`, D: 'say "hi"\tC:\\new\nline \\$x', B: `it's "both"`, E: "" });
  });

  it("reads multiline values, with LF and CRLF alike", () => {
    const source = 'KEY="-----BEGIN\nabc=\n# not a comment\n-----END"\nNEXT=\'a\nb\'\nLAST=x';
    const expected = { KEY: "-----BEGIN\nabc=\n# not a comment\n-----END", NEXT: "a\nb", LAST: "x" };
    expect(parse(source)).toEqual(expected);
    expect(parse(source.replace(/\n/g, "\r\n"))).toEqual(expected);
  });

  it("reports the line of anything else, never its content", () => {
    for (const [source, line] of [
      ["A=1\nfakesecretline", 2],
      ["A=1\nfake+secret/line==", 2],
      ["A=1\r\n\r\nB=\"fakesecret", 3],
      ["B='x' fakesecret", 1],
      ["1A=fakesecret", 1],
    ] as const) {
      let message = "";
      try {
        parseEnvFile(source);
      } catch (error) {
        message = String(error);
      }
      expect(message, source).toContain(`line ${line}:`);
      expect(message, source).not.toMatch(/fake/);
    }
  });
});
