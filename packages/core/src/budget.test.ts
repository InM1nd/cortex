import { describe, expect, it } from "vitest";
import { estimateTokens, formatSearchLine, packNotesWithinBudget, utf8ByteLength } from "./budget.ts";

describe("utf8ByteLength / estimateTokens", () => {
  it("counts UTF-8 bytes, not UTF-16 code units", () => {
    expect(utf8ByteLength("")).toBe(0);
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("я")).toBe(2);
    expect(utf8ByteLength("€")).toBe(3);
    expect(utf8ByteLength("😀")).toBe(4);
  });

  it("estimates four bytes per token, rounding up", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("a")).toBe(1);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("привет")).toBe(3);
  });
});

describe("packNotesWithinBudget", () => {
  const note = (id: string, size: number) => ({ id, content: "x".repeat(size) });

  it("packs whole notes in input order and charges separators between them", () => {
    const result = packNotesWithinBudget([note("a", 4), note("b", 4)], 10);
    expect(result.packed.map((n) => n.id)).toEqual(["a", "b"]);
    expect(result.totalBytes).toBe(10);
    expect(result.omitted).toEqual([]);
  });

  it("skips oversized notes and keeps packing smaller later ones", () => {
    const result = packNotesWithinBudget([note("a", 5), note("huge", 50), note("b", 3)], 10);
    expect(result.packed.map((n) => n.id)).toEqual(["a", "b"]);
    expect(result.omitted).toEqual([{ id: "huge", bytes: 50, reason: "oversized" }]);
  });

  it("records notes that would overflow the remaining budget", () => {
    const result = packNotesWithinBudget([note("a", 6), note("b", 6), note("c", 1)], 10);
    expect(result.packed.map((n) => n.id)).toEqual(["a", "c"]);
    expect(result.omitted).toEqual([{ id: "b", bytes: 6, reason: "budget" }]);
    expect(result.totalBytes).toBe(9);
  });

  it("measures multibyte content in bytes", () => {
    const result = packNotesWithinBudget([{ id: "ru", content: "яяя" }], 5);
    expect(result.omitted).toEqual([{ id: "ru", bytes: 6, reason: "oversized" }]);
  });

  it("never exceeds the budget and is deterministic", () => {
    const items = Array.from({ length: 50 }, (_, i) => note(`n${i}`, (i * 37) % 23));
    for (const max of [0, 1, 7, 40, 100, 1000]) {
      for (const sep of [0, 1, 2, 5]) {
        const first = packNotesWithinBudget(items, max, sep);
        const second = packNotesWithinBudget(items, max, sep);
        expect(first).toEqual(second);
        const joined = first.packed.map((n) => n.content).join("-".repeat(sep));
        expect(utf8ByteLength(joined)).toBe(first.totalBytes);
        expect(first.totalBytes).toBeLessThanOrEqual(max);
        expect(first.packed.length + first.omitted.length).toBe(items.length);
      }
    }
  });

  it("handles empty input and a zero budget", () => {
    expect(packNotesWithinBudget([], 100)).toEqual({ packed: [], omitted: [], totalBytes: 0 });
    expect(packNotesWithinBudget([note("empty", 0)], 0).packed).toHaveLength(1);
  });
});

describe("formatSearchLine", () => {
  const base = {
    id: "n1",
    type: "solution",
    project_key: "cortex",
    stale: false,
    title: "Pool connections",
    summary: "Use pgbouncer",
    token_estimate: 42,
  };

  it("renders a compact line", () => {
    expect(formatSearchLine(base)).toBe("n1 · solution · cortex · Pool connections — Use pgbouncer (~42 tok)");
  });

  it("marks stale notes and unassigned projects", () => {
    expect(formatSearchLine({ ...base, project_key: null, stale: true })).toBe(
      "n1 · solution · unassigned · ⚠ Pool connections — Use pgbouncer (~42 tok)",
    );
  });
});
