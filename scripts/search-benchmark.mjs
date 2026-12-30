// Search quality benchmark: Recall@5, MRR, false positives on unrelated queries, latency p50/p95, and a
// sweep of cosine cut-offs for the vector branch of search_notes. Read-only: the session is opened with
// default_transaction_read_only=on, so it is safe against a live database.
//
//   DATABASE_URL=postgres://... GEMINI_API_KEY=... node scripts/search-benchmark.mjs <cases.json> \
//     [--owner <uuid>] [--cache <vectors.json>]
//
// Without GEMINI_API_KEY only the lexical branches are measured. Queries are sent to Gemini with the
// owner's settings.embed_model and spend the same quota as the live functions; --cache keeps the vectors
// between runs. Needs psql. Cases: { "related": [{ "query", "expect": ["slug", ...] }],
// "unrelated": ["query", ...] }; see search-benchmark.example.json. Keep a file that names your own notes
// out of git (supabase/.temp/ is ignored).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const K = 5;

export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** `runs`: [{ expect: string[], results: string[] }]; an empty `expect` marks an unrelated query. */
export function score(runs) {
  const related = runs.filter((run) => run.expect.length > 0);
  const unrelated = runs.filter((run) => run.expect.length === 0);
  const mean = (values) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);
  return {
    recall: mean(related.map(({ expect, results }) => {
      const top = results.slice(0, K);
      return expect.filter((slug) => top.includes(slug)).length / Math.min(expect.length, K);
    })),
    mrr: mean(related.map(({ expect, results }) => {
      const rank = results.findIndex((slug) => expect.includes(slug));
      return rank < 0 ? 0 : 1 / (rank + 1);
    })),
    falsePositiveRate: mean(unrelated.map(({ results }) => (results.length > 0 ? 1 : 0))),
    unrelatedResults: mean(unrelated.map(({ results }) => results.length)),
    relatedResults: mean(related.map(({ results }) => results.length)),
  };
}

/** Same rule as vector_ranked: distance <= max, and within `margin` of the nearest note. `distances` is sorted. */
export function vectorHits(distances, max, margin) {
  const limit = Math.min(max, (distances[0]?.d ?? Infinity) + margin);
  return distances.filter(({ d }) => d <= limit).map(({ slug }) => slug);
}

export function parseCases(raw) {
  const related = raw.related ?? [];
  const unrelated = raw.unrelated ?? [];
  if (related.length + unrelated.length === 0) throw new Error("no cases");
  for (const { query, expect } of related) {
    if (typeof query !== "string" || !Array.isArray(expect) || expect.length === 0) {
      throw new Error(`related case needs "query" and a non-empty "expect": ${JSON.stringify({ query, expect })}`);
    }
  }
  return [...related, ...unrelated.map((query) => ({ query, expect: [] }))];
}

const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

function psql(sql) {
  const result = spawnSync("psql", [process.env.DATABASE_URL, "-XqAt", "-v", "ON_ERROR_STOP=1"], {
    input: `SET search_path = public, extensions;\n${sql}`,
    encoding: "utf8",
    maxBuffer: 1 << 30,
    env: { ...process.env, PGOPTIONS: "-c default_transaction_read_only=on" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim());
  return result.stdout.trim().split("\n");
}

async function embed(model, text, retries = 3) {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    body: JSON.stringify({ content: { parts: [{ text }] }, taskType: "RETRIEVAL_QUERY", outputDimensionality: 768 }),
  });
  if (response.status === 429 && retries > 0) {
    console.error("Gemini rate limit, waiting 60 s");
    await new Promise((resolve) => setTimeout(resolve, 60_000));
    return embed(model, text, retries - 1);
  }
  if (!response.ok) throw new Error(`Gemini responded ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return `[${(await response.json()).embedding.values.join(",")}]`;
}

const pct = (value) => (value === null ? "-" : `${(value * 100).toFixed(1)}%`);
const num = (value, digits) => (value === null ? "-" : value.toFixed(digits));

function row(label, s) {
  console.log(
    `${label.padEnd(22)} ${pct(s.recall).padStart(8)} ${num(s.mrr, 3).padStart(6)} ${pct(s.falsePositiveRate).padStart(8)}` +
      ` ${num(s.unrelatedResults, 1).padStart(9)} ${num(s.relatedResults, 1).padStart(9)}`,
  );
}

async function main(args) {
  const flag = (name) => {
    const at = args.indexOf(name);
    return at < 0 ? null : args.splice(at, 2)[1];
  };
  const ownerArg = flag("--owner");
  const cachePath = flag("--cache");
  if (args.length !== 1 || !process.env.DATABASE_URL) {
    console.error("usage: DATABASE_URL=... [GEMINI_API_KEY=...] node scripts/search-benchmark.mjs <cases.json> [--owner <uuid>] [--cache <vectors.json>]");
    process.exit(2);
  }
  const cases = parseCases(JSON.parse(readFileSync(args[0], "utf8")));
  const [owner] = ownerArg
    ? [ownerArg]
    : psql("SELECT owner_id FROM notes GROUP BY 1 ORDER BY count(*) DESC LIMIT 1;");
  if (!owner) throw new Error("no notes in the database");

  const missing = psql(
    `SELECT s FROM unnest(ARRAY[${cases.flatMap((c) => c.expect).map(literal).join(",")}]::text[]) s
      WHERE NOT EXISTS (SELECT 1 FROM notes WHERE slug = s AND owner_id = ${literal(owner)}
                          AND deleted_at IS NULL AND status IN ('active', 'proposed'));`,
  ).filter(Boolean);
  if (missing.length > 0) throw new Error(`expected notes not found or not searchable: ${missing.join(", ")}`);

  const [model] = psql(
    `SELECT coalesce((SELECT embed_model FROM settings WHERE owner_id = ${literal(owner)}), 'gemini-embedding-001');`,
  );
  const vectors = [];
  const embedMs = [];
  if (process.env.GEMINI_API_KEY) {
    const cache = cachePath && existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};
    for (const { query } of cases) {
      const key = `${model}\n${query}`;
      if (!cache[key]) {
        const start = performance.now();
        cache[key] = await embed(model, query);
        embedMs.push(performance.now() - start);
      }
      vectors.push(cache[key]);
    }
    if (cachePath) writeFileSync(cachePath, JSON.stringify(cache));
  }

  // One session for all queries, so timings exclude connection setup. The first query only warms the cache.
  const search = (query, vector) =>
    `SELECT coalesce(json_agg(slug), '[]') FROM search_notes(${literal(query)}, ${vector}, '*', true, NULL,
       ARRAY['active', 'proposed'], 20, ${literal(owner)});`;
  const script = cases.map(({ query }, i) => {
    const vector = vectors[i] ? `${literal(vectors[i])}::vector` : "NULL";
    const distances = vectors[i]
      ? `SELECT json_agg(json_build_object('slug', slug, 'd', d) ORDER BY d) FROM (
           SELECT slug, embedding <=> ${vector} AS d FROM notes WHERE owner_id = ${literal(owner)}
             AND embedding IS NOT NULL AND deleted_at IS NULL AND status IN ('active', 'proposed')) t;`
      : "SELECT '[]';";
    return `\\timing on\n${search(query, vector)}\n\\timing off\n${search(query, "NULL")}\n${distances}`;
  });
  const lines = psql(`${search("warm up", "NULL")}\n${script.join("\n")}`).slice(1);
  const runs = cases.map((testCase, i) => {
    const [results, time, lexical, distances] = lines.slice(i * 4, i * 4 + 4);
    return {
      ...testCase,
      results: JSON.parse(results),
      ms: Number(/([\d.]+) ms/.exec(time)[1]),
      lexical: JSON.parse(lexical),
      distances: JSON.parse(distances) ?? [],
    };
  });

  console.log(`${cases.length} queries, ${vectors.length ? model : "lexical only (no GEMINI_API_KEY)"}\n`);
  console.log(`${"".padEnd(22)} Recall@${K}    MRR  unrel>0  res/unrel   res/rel`);
  row("search_notes", score(runs));
  row("  lexical only", score(runs.map((run) => ({ ...run, results: run.lexical }))));
  const latency = (label, ms) =>
    ms.length && console.log(`${label} p50 ${percentile(ms, 50).toFixed(1)} ms, p95 ${percentile(ms, 95).toFixed(1)} ms`);
  console.log();
  latency("search_notes", runs.map((run) => run.ms));
  latency("query embedding", embedMs);

  if (vectors.length > 0) {
    const stats = (label, values) =>
      values.length && console.log(
        `${label.padEnd(34)} ${[0, 10, 50, 90, 100].map((p) => percentile(values, p).toFixed(3)).join("  ")}`,
      );
    const expected = runs.flatMap((run) => run.distances.filter(({ slug }) => run.expect.includes(slug)).map(({ d }) => d));
    const nearest = runs.filter((run) => run.expect.length === 0 && run.distances[0]).map((run) => run.distances[0].d);
    const gaps = runs.flatMap((run) =>
      run.distances.filter(({ slug }) => run.expect.includes(slug)).map(({ d }) => d - run.distances[0].d)
    );
    console.log(`\nCosine distance${"".padEnd(20)}  min    p10    p50    p90    max`);
    stats("related query -> expected note", expected);
    stats("  same, minus the nearest note", gaps);
    stats("unrelated query -> nearest note", nearest);

    console.log(`\nVector branch alone    Recall@${K}    MRR  unrel>0  res/unrel   res/rel`);
    for (const margin of [Infinity, 0.1, 0.07, 0.05]) {
      for (const max of [0.65, 0.45, 0.42, 0.4, 0.38, 0.36, 0.34, 0.32]) {
        row(`max ${max.toFixed(2)} margin ${margin === Infinity ? "-" : margin}`, score(runs.map((run) => ({
          ...run,
          results: vectorHits(run.distances, max, margin),
        }))));
      }
    }
  }

  const misses = runs.filter((run) => run.expect.some((slug) => !run.results.slice(0, K).includes(slug)));
  console.log(`\nNot in top ${K}: ${misses.length ? "" : "none"}`);
  for (const run of misses) console.log(`  ${run.query} -> ${run.expect.filter((s) => !run.results.slice(0, K).includes(s))}`);
  const noisy = runs.filter((run) => run.expect.length === 0 && run.results.length > 0);
  console.log(`\nUnrelated queries with results: ${noisy.length ? "" : "none"}`);
  for (const run of noisy) {
    console.log(`  ${run.query} -> ${run.results.length} (${run.lexical.length} lexical, nearest ${num(run.distances[0]?.d ?? null, 3)})`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
