import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseCases, percentile, score, vectorHits } from "./search-benchmark.mjs";

test("score: recall@5, MRR and false positives", () => {
  const result = score([
    { expect: ["a"], results: ["a", "b"] },
    { expect: ["a", "z"], results: ["b", "a"] },
    { expect: ["f"], results: ["a", "b", "c", "d", "e", "f"] },
    { expect: ["q"], results: [] },
    { expect: [], results: ["a", "b", "c"] },
    { expect: [], results: [] },
  ]);
  assert.equal(result.recall, (1 + 0.5 + 0 + 0) / 4);
  assert.equal(result.mrr, (1 + 1 / 2 + 1 / 6 + 0) / 4);
  assert.equal(result.falsePositiveRate, 0.5);
  assert.equal(result.unrelatedResults, 1.5);
  assert.equal(score([{ expect: ["a"], results: [] }]).falsePositiveRate, null);
});

test("percentile uses the nearest rank", () => {
  const values = [5, 1, 4, 2, 3];
  assert.deepEqual([0, 50, 95, 100].map((p) => percentile(values, p)), [1, 3, 5, 5]);
  assert.equal(percentile([], 50), null);
});

test("vectorHits applies the absolute and the relative cut-off", () => {
  const distances = [{ slug: "a", d: 0.2 }, { slug: "b", d: 0.27 }, { slug: "c", d: 0.3 }, { slug: "d", d: 0.5 }];
  assert.deepEqual(vectorHits(distances, 0.37, 0.08), ["a", "b"]);
  assert.deepEqual(vectorHits(distances, 0.37, Infinity), ["a", "b", "c"]);
  assert.deepEqual(vectorHits(distances, 0.1, Infinity), []);
  assert.deepEqual(vectorHits([], 0.37, 0.08), []);
});

test("parseCases accepts the example and rejects cases without an expected note", () => {
  const example = JSON.parse(readFileSync(new URL("./search-benchmark.example.json", import.meta.url), "utf8"));
  assert.equal(parseCases(example).filter(({ expect }) => expect.length === 0).length, example.unrelated.length);
  assert.throws(() => parseCases({ related: [{ query: "x", expect: [] }] }), /non-empty "expect"/);
  assert.throws(() => parseCases({}), /no cases/);
});
