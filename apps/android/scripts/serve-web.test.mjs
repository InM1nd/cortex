import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveInside, startServer } from "./serve-web.mjs";

test("serves files with MIME types and falls back to index.html for routes", async () => {
  const root = await mkdtemp(join(tmpdir(), "serve-web-"));
  await mkdir(join(root, "_expo"));
  await writeFile(join(root, "index.html"), "<!doctype html><title>app</title>");
  await writeFile(join(root, "_expo", "app.js"), "console.log(1)");
  const server = await startServer({ root, port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const js = await fetch(`${base}/_expo/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type"), /text\/javascript/);
    for (const route of ["/", "/feed", "/note/abc?edit=1", "/settings/"]) {
      const res = await fetch(base + route);
      assert.equal(res.status, 200, route);
      assert.match(await res.text(), /<title>app<\/title>/);
    }
    assert.equal((await fetch(`${base}/missing.js`)).status, 404);
    assert.equal((await fetch(`${base}/x`, { method: "POST" })).status, 405);
  } finally {
    server.close();
    await rm(root, { recursive: true });
  }
});

test("never resolves outside the root", () => {
  assert.equal(resolveInside("/srv/dist", "/../etc/passwd"), null);
  assert.equal(resolveInside("/srv/dist", "/%2e%2e/etc/passwd"), null);
  assert.equal(resolveInside("/srv/dist", "/%E0%A4%A"), null);
  assert.equal(resolveInside("/srv/dist", "/feed"), "/srv/dist/feed");
});
