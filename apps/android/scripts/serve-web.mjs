#!/usr/bin/env node
// Static server for the web preview build (`dist/`): proper MIME types, SPA fallback to index.html.
// Usage: node scripts/serve-web.mjs [--port 8081] [--host 0.0.0.0] [--dir dist]
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

/** Maps a URL path to a file inside `root`, or null when it would escape it. */
export function resolveInside(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);
  } catch {
    return null;
  }
  const file = normalize(join(root, decoded));
  return file === root || file.startsWith(root + sep) ? file : null;
}

async function fileAt(path) {
  try {
    const info = await stat(path);
    if (info.isFile()) return path;
    if (info.isDirectory()) {
      const index = join(path, "index.html");
      if ((await stat(index)).isFile()) return index;
    }
  } catch {
    // missing
  }
  return null;
}

export function startServer({ root, port, host }) {
  const index = join(root, "index.html");
  const server = createServer(async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const target = resolveInside(root, req.url ?? "/");
    if (target === null) {
      res.writeHead(400).end("Bad path");
      return;
    }
    let file = await fileAt(target);
    // Missing asset (has an extension) is a real 404; anything else is a client route -> index.html.
    if (!file && extname(target) === "") file = await fileAt(index);
    if (!file) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    const info = await stat(file);
    const hashed = file.includes(`${sep}_expo${sep}`) || file.includes(`${sep}assets${sep}`);
    res.writeHead(200, {
      "Content-Type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    });
    if (req.method === "HEAD") res.end();
    else createReadStream(file).pipe(res);
  });
  return new Promise((done) => server.listen(port, host, () => done(server)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = fileURLToPath(new URL("..", import.meta.url));
  const root = resolve(here, arg("dir", "dist"));
  const port = Number(arg("port", process.env.PORT ?? "8081"));
  const host = arg("host", "0.0.0.0");
  try {
    await stat(join(root, "index.html"));
  } catch {
    console.error(`No build at ${root}. Run: pnpm --filter @cortex/android build:web`);
    process.exit(1);
  }
  await startServer({ root, port, host });
  console.log(`Cortex web preview: serving ${root} on http://${host}:${port}`);
}
