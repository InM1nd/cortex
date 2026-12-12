import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { estimateTokens, utf8ByteLength } from "@cortex/core";
import { beforeEach, describe, expect, it } from "vitest";
import { NotLoggedInError } from "./auth.ts";
import { OfflineError } from "./config.ts";
import { createMcpServer } from "./mcp.ts";
import { renderMirror, writeMirror } from "./mirror.ts";
import { resetProjectRegistry } from "./repo.ts";
import { FakeStore, makeNote, makeRepo, tempDir } from "./test/fakes.ts";
import { callTool, OFFLINE_NOTE, packForAgent, TOOL_DEFINITIONS, type ToolContext, type ToolResult } from "./tools.ts";

const APP = "github.com/me/app";
const out = (result: ToolResult) => result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");

let store: FakeStore;
let ctx: ToolContext;
let ids = 0;

beforeEach(() => {
  resetProjectRegistry();
  store = new FakeStore();
  ctx = {
    cwd: makeRepo(),
    mirrorDir: tempDir("mirror"),
    store: async () => {
      if (store.offline) throw new OfflineError("fetch failed");
      return store;
    },
    uuid: () => `aaaaaaaa-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
  };
});

describe("TOOL_DEFINITIONS", () => {
  it("exposes exactly three tools within a 600-token budget", () => {
    expect(TOOL_DEFINITIONS.map((t) => t.name)).toEqual(["brain_search", "brain_get", "brain_save"]);
    expect(estimateTokens(JSON.stringify(TOOL_DEFINITIONS))).toBeLessThanOrEqual(600);
  });
});

describe("brain_search", () => {
  it("scopes to the current repo (registering it) plus _shared and returns compact lines", async () => {
    store.notes.push(
      makeNote({ slug: "retry", title: "Retry", project_key: APP, summary: "Backoff helper", type: "snippet", token_estimate: 12 }),
      makeNote({ slug: "outbox", title: "Outbox", project_key: "_shared", summary: "Queue writes", stale: true, token_estimate: 5 }),
      makeNote({ slug: "other", title: "Other", project_key: "github.com/x/y" }),
    );
    const result = await callTool(ctx, "brain_search", { query: "" });
    expect(store.insertedProjects).toEqual([{ key: APP, aliases: [APP], title: expect.any(String) }]);
    expect(store.searchCalls[0]?.projectKey).toBe(APP);
    const lines = out(result).split("\n");
    expect(lines).toEqual([
      `${store.notes[0]?.id} · snippet · ${APP} · Retry — Backoff helper (~12 tok)`,
      `${store.notes[1]?.id} · note · _shared · ⚠ Outbox — Queue writes (~5 tok)`,
    ]);
  });

  it('searches every project with project: "*"', async () => {
    await callTool(ctx, "brain_search", { query: "x", project: "*", type: "snippet", limit: 3 });
    expect(store.searchCalls[0]).toEqual({ query: "x", projectKey: null, types: ["snippet"], limit: 3 });
  });

  it("falls back to the local mirror when the server is unreachable", async () => {
    const notes = [
      makeNote({ slug: "retry-jitter", title: "Retry with jitter", project_key: APP, summary: "Backoff", tags: ["network"] }),
      makeNote({ slug: "outbox", title: "Outbox pattern", project_key: "_shared", summary: "Retry queue", stale: true }),
      makeNote({ slug: "elsewhere", title: "Retry elsewhere", project_key: "github.com/x/y" }),
      makeNote({ slug: "gone", title: "Retry archived", project_key: APP, status: "archived" }),
      makeNote({ slug: "finished", title: "Retry finished", project_key: APP, status: "done", reuse_status: "proven" }),
    ];
    const projects = [
      { key: "_shared", aliases: [], title: "Shared" },
      { key: APP, aliases: [], title: "app" },
      { key: "github.com/x/y", aliases: [], title: "y" },
    ];
    await writeMirror(ctx.mirrorDir, renderMirror({ projects, notes, links: [], attachments: [] }), async () => new Uint8Array());
    store.offline = true;

    const scoped = out(await callTool(ctx, "brain_search", { query: "retry" })).split("\n");
    expect(scoped[0]).toBe(OFFLINE_NOTE);
    expect(scoped.slice(1)).toEqual([
      `${notes[0]?.id} · note · ${APP} · Retry with jitter — Backoff (~${notes[0]?.token_estimate} tok)`,
      `${notes[1]?.id} · note · _shared · ⚠ Outbox pattern — Retry queue (~${notes[1]?.token_estimate} tok)`,
    ]);
    const all = out(await callTool(ctx, "brain_search", { query: "retry", project: "*" }));
    expect(all).toContain("Retry elsewhere");
    expect(all).not.toContain("Retry archived");
    expect(all).not.toContain("Retry finished");
  });
  it("lists an empty offline query newest first from a real mirror", async () => {
    const notes = [
      makeNote({ slug: "alpha", title: "Alpha", project_key: APP, updated_at: "2026-01-01T10:00:00.000Z" }),
      makeNote({ slug: "zulu", title: "Zulu", project_key: APP, updated_at: "2026-12-09T10:00:00.000Z" }),
    ];
    await writeMirror(
      ctx.mirrorDir,
      renderMirror({ projects: [{ key: APP, aliases: [], title: "app" }], notes, links: [], attachments: [] }),
      async () => new Uint8Array(),
    );
    store.offline = true;
    const lines = out(await callTool(ctx, "brain_search", { query: "" })).split("\n");
    expect(lines.slice(1).map((l) => l.split(" · ")[3]?.split(" — ")[0])).toEqual(["Zulu", "Alpha"]);
  });
});

describe("brain_get", () => {
  it("packs whole notes within max_bytes, lists omitted ids and attachment metadata without bytes", async () => {
    store.projects.push({ key: APP, aliases: [] });
    const small = makeNote({ slug: "small", title: "Small", project_key: APP, body_md: "short body" });
    const huge = makeNote({ slug: "huge", title: "Huge", project_key: APP, body_md: "x".repeat(5000) });
    const medium = makeNote({ slug: "medium", title: "Medium", project_key: APP, body_md: "m".repeat(1500) });
    const tail = makeNote({ slug: "tail", title: "Tail", project_key: APP, body_md: "t".repeat(1500) });
    store.notes.push(small, huge, medium, tail);
    store.attachments.push({
      id: "bbbbbbbb-0000-4000-8000-000000000001",
      note_id: small.id,
      filename: "diagram.png",
      mime: "image/png",
      bytes: 2048,
      sha256: "f".repeat(64),
      summary: "Sequence diagram of the flush loop",
      status: "ready",
      storage_path: "u/b/diagram.png",
      created_at: "2026-12-01T00:00:00.000Z",
    });
    const missing = "cccccccc-0000-4000-8000-000000000000";

    const maxBytes = 3000;
    const text = out(await callTool(ctx, "brain_get", { ids: [small.id, huge.id, medium.id, tail.id, missing], max_bytes: maxBytes }));
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(maxBytes);
    expect(text).toContain("## Small\n");
    expect(text).toContain("short body");
    expect(text).toContain(`- diagram.png (image/png) — Sequence diagram of the flush loop · ${join(ctx.mirrorDir, "me-app", "_assets", "diagram.png")}`);
    expect(text).toContain("m".repeat(1500));
    expect(text).not.toContain("t".repeat(1500).slice(0, 100));
    expect(text).not.toContain("xxxxxxxxxx");
    const footer = text.split("\n").at(-1) ?? "";
    expect(footer).toMatch(new RegExp(`^Omitted: ${huge.id} \\(oversized, \\d+ B\\); ${tail.id} \\(budget, \\d+ B\\); ${missing} \\(not found\\)$`));
  });

  it("never exceeds max_bytes even when the footer forces more omissions", () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ id: `id-${i}-${"z".repeat(30)}`, content: "c".repeat(150) }));
    for (const max of [500, 620, 777, 1000]) {
      expect(utf8ByteLength(packForAgent(items, [], max))).toBeLessThanOrEqual(max);
    }
  });

  it("treats a trashed note as not found", async () => {
    const note = makeNote({ slug: "gone", title: "Gone", deleted_at: "2026-12-01T00:00:00.000Z" });
    store.notes.push(note);
    expect(out(await callTool(ctx, "brain_search", { query: "gone", project: "*" }))).not.toContain(note.id);
    expect(out(await callTool(ctx, "brain_get", { ids: [note.id] }))).toContain(`${note.id} (not found)`);
  });

  it("reads notes from the mirror when offline", async () => {
    const note = makeNote({ slug: "cached", title: "Cached note", project_key: "_shared", body_md: "from disk" });
    await writeMirror(
      ctx.mirrorDir,
      renderMirror({ projects: [{ key: "_shared", aliases: [], title: "Shared" }], notes: [note], links: [], attachments: [] }),
      async () => new Uint8Array(),
    );
    store.offline = true;
    const text = out(await callTool(ctx, "brain_get", { ids: [note.id, "nope"] }));
    expect(text.startsWith(`${OFFLINE_NOTE}\n## Cached note\n`)).toBe(true);
    expect(text).toContain("from disk");
    expect(text).toContain("Omitted: nope (not in mirror)");
  });
});

describe("brain_save", () => {
  const harvest = {
    title: "Retry with jitter",
    summary: "Backoff helper",
    body_md: "Use `retry()`.",
    type: "snippet",
    tags: ["network"],
    source: { repo_key: APP, path: "src/retry.ts", blob_sha: "abc" },
    dedupe_key: `harvest:${APP}:retry-with-jitter`,
  };

  it("saves a structured draft in the auto-registered repo project and upserts by dedupe_key", async () => {
    const first = out(await callTool(ctx, "brain_save", harvest));
    expect(first).toMatch(/^saved draft .+ · github\.com\/me\/app · retry-with-jitter$/);
    expect(store.notes).toHaveLength(1);
    expect(store.notes[0]).toMatchObject({ status: "draft", origin: "harvest", project_key: APP, type: "snippet", dedupe_key: harvest.dedupe_key });

    expect(out(await callTool(ctx, "brain_save", harvest))).toMatch(/^unchanged /);
    store.notes[0]!.status = "active";
    expect(out(await callTool(ctx, "brain_save", { ...harvest, body_md: "Use `retry()` v2." }))).toMatch(/^updated draft /);
    expect(store.notes).toHaveLength(1);
    expect(store.notes[0]).toMatchObject({ status: "draft", body_md: "Use `retry()` v2." });
  });

  it("restores a trashed note saved again under its dedupe_key", async () => {
    await callTool(ctx, "brain_save", harvest);
    store.notes[0]!.deleted_at = "2026-12-01T00:00:00.000Z";
    expect(out(await callTool(ctx, "brain_save", harvest))).toMatch(/^updated draft /);
    expect(store.notes).toHaveLength(1);
    expect(store.notes[0]).toMatchObject({ deleted_at: null, status: "draft" });
  });

  it("uses origin agent and collision-safe slugs without a harvest dedupe key", async () => {
    store.projects.push({ key: APP, aliases: [] });
    await callTool(ctx, "brain_save", { title: "Same", body_md: "a" });
    const second = out(await callTool(ctx, "brain_save", { title: "Same", body_md: "b" }));
    expect(second).toMatch(/· same-2$/);
    expect(store.notes.map((n) => n.origin)).toEqual(["agent", "agent"]);
  });

  it("enforces the 6000-byte body and 160-char summary caps", async () => {
    const big = await callTool(ctx, "brain_save", { title: "Big", body_md: "я".repeat(3001) });
    expect(big.isError).toBe(true);
    expect(out(big)).toContain("6002 bytes; max 6000");
    const long = await callTool(ctx, "brain_save", { title: "Long", body_md: "ok", summary: "s".repeat(161) });
    expect(long.isError).toBe(true);
    expect(store.notes).toHaveLength(0);
  });

  it("rejects unknown projects", async () => {
    const result = await callTool(ctx, "brain_save", { title: "T", body_md: "b", project: "github.com/nobody/none" });
    expect(result.isError).toBe(true);
    expect(out(result)).toContain("unknown project");
  });

  it("turns raw_text into an mcp capture and attaches a file to it", async () => {
    const file = join(tempDir("file"), "notes.md");
    writeFileSync(file, "# hello");
    const result = out(await callTool(ctx, "brain_save", { raw_text: "idea: offline mirror", file_path: file }));
    expect(store.captures).toEqual([{ id: expect.any(String), raw_text: "idea: offline mirror", client_id: expect.any(String) }]);
    expect(result).toContain(`capture ${store.captures[0]?.id} queued for triage`);
    const attachment = store.attachments[0];
    expect(attachment).toMatchObject({
      capture_id: store.captures[0]?.id,
      note_id: null,
      filename: "notes.md",
      mime: "text/markdown",
      bytes: 7,
      sha256: createHash("sha256").update("# hello").digest("hex"),
    });
    expect([...store.uploads.keys()]).toEqual([`${store.userId}/${attachment?.id}/notes.md`]);
  });

  it("refuses missing files before writing anything", async () => {
    const result = await callTool(ctx, "brain_save", { raw_text: "x", file_path: "/nonexistent/file.pdf" });
    expect(result.isError).toBe(true);
    expect(store.captures).toHaveLength(0);
  });

  describe("reuse", () => {
    const artifact = { title: "Retry helper", summary: "Backoff with jitter", body_md: "Use `retry()`.", type: "snippet" };

    it('reuse:"proven" saves a _shared draft tagged proven, links it to the task and marks the task', async () => {
      const task = makeNote({ slug: "ship-retry", project_key: APP, status: "done", reuse_status: "unassessed" });
      store.notes.push(task);
      const result = out(await callTool(ctx, "brain_save", { ...artifact, tags: ["network", "proven"], reuse: "proven", derived_from: task.id }));
      const saved = store.notes.find((n) => n.slug === "retry-helper");
      expect(saved).toMatchObject({ status: "draft", project_key: "_shared", tags: ["network", "proven"], origin: "harvest" });
      expect(store.links).toEqual([
        {
          from_id: saved?.id,
          to_id: task.id,
          kind: "implements",
          created_by: "agent",
          confirmed: true,
          reason: "Reusable artifact from completed task",
        },
      ]);
      expect(task.reuse_status).toBe("proven");
      expect(result.split("\n")).toEqual([
        `saved draft ${saved?.id} · _shared · retry-helper`,
        `linked ${saved?.id} implements ${task.id}`,
        `marked ${task.id} reuse=proven`,
      ]);

      // Re-saving by dedupe_key updates the same note and keeps a single link.
      await callTool(ctx, "brain_save", { ...artifact, dedupe_key: "k", reuse: "proven", derived_from: task.id });
      await callTool(ctx, "brain_save", { ...artifact, dedupe_key: "k", reuse: "proven", derived_from: task.id });
      expect(store.links.filter((l) => l.from_id === store.notes.find((n) => n.dedupe_key === "k")?.id)).toHaveLength(1);
    });

    it('reuse:"proven" keeps an explicit project and adds the proven tag', async () => {
      store.projects.push({ key: APP, aliases: [] });
      await callTool(ctx, "brain_save", { ...artifact, project: APP, reuse: "proven" });
      expect(store.notes[0]).toMatchObject({ project_key: APP, tags: ["proven"], status: "draft" });
      expect(store.links).toHaveLength(0);
    });

    it('reuse:"none" only marks the task, without a note or capture', async () => {
      const task = makeNote({ slug: "one-off", status: "done", reuse_status: "unassessed" });
      store.notes.push(task);
      expect(out(await callTool(ctx, "brain_save", { reuse: "none", derived_from: task.id }))).toBe(`marked ${task.id} reuse=none`);
      expect(task.reuse_status).toBe("none");
      expect(store.notes).toHaveLength(1);
      expect(store.captures).toHaveLength(0);
      expect(store.links).toHaveLength(0);
    });

    it("derived_from without reuse links the new note but leaves reuse_status alone", async () => {
      store.projects.push({ key: APP, aliases: [] });
      const task = makeNote({ slug: "task", project_key: APP, status: "done", reuse_status: "unassessed" });
      store.notes.push(task);
      await callTool(ctx, "brain_save", { ...artifact, derived_from: task.id });
      expect(store.links).toMatchObject([{ to_id: task.id, kind: "implements" }]);
      expect(task.reuse_status).toBe("unassessed");
    });

    it("rejects bad reuse arguments before writing anything", async () => {
      const missing = "dddddddd-0000-4000-8000-000000000000";
      const cases = [
        [{ reuse: "none" }, "requires derived_from"],
        [{ reuse: "none", derived_from: "not-a-uuid" }, "derived_from"],
        [{ reuse: "none", derived_from: missing }, `derived_from note ${missing} not found`],
        [{ reuse: "proven", title: "T" }, "requires title + body_md"],
        [{ reuse: "proven", raw_text: "x", title: "T", body_md: "b" }, "requires title + body_md"],
        [{ ...artifact, reuse: "proven", derived_from: missing }, "not found"],
        [{ raw_text: "x", derived_from: missing }, "derived_from requires title + body_md"],
        [{ reuse: "maybe", derived_from: missing }, "reuse"],
      ] as const;
      for (const [args, message] of cases) {
        const result = await callTool(ctx, "brain_save", args);
        expect(result.isError, JSON.stringify(args)).toBe(true);
        expect(out(result)).toContain(message);
      }
      expect(store.notes).toHaveLength(0);
      expect(store.captures).toHaveLength(0);
      expect(store.updates).toHaveLength(0);
      expect(store.links).toHaveLength(0);
    });
  });

  it("reports offline saves as errors", async () => {
    store.offline = true;
    const result = await callTool(ctx, "brain_save", { raw_text: "x" });
    expect(result.isError).toBe(true);
    expect(out(result)).toContain("nothing was saved");
  });
});

describe("outside a git repo", () => {
  const writeTwoProjectMirror = async () => {
    const notes = [
      makeNote({ slug: "shared-retry", title: "Retry shared", project_key: "_shared" }),
      makeNote({ slug: "private-retry", title: "Retry private", project_key: APP }),
    ];
    const projects = [
      { key: "_shared", aliases: [], title: "Shared" },
      { key: APP, aliases: [], title: "app" },
    ];
    await writeMirror(ctx.mirrorDir, renderMirror({ projects, notes, links: [], attachments: [] }), async () => new Uint8Array());
    return notes;
  };

  it("scopes search to _shared online and offline, never to every project", async () => {
    ctx.cwd = tempDir("nogit");
    await callTool(ctx, "brain_search", { query: "retry" });
    expect(store.searchCalls[0]?.projectKey).toBe("_shared");
    expect(store.insertedProjects).toEqual([]);

    await writeTwoProjectMirror();
    store.offline = true;
    const offline = out(await callTool(ctx, "brain_search", { query: "retry" }));
    expect(offline).toContain("Retry shared");
    expect(offline).not.toContain("Retry private");
    expect(out(await callTool(ctx, "brain_search", { query: "retry", project: "*" }))).toContain("Retry private");
  });

  it('still searches everything with project: "*"', async () => {
    ctx.cwd = tempDir("nogit");
    await callTool(ctx, "brain_search", { query: "x", project: "*" });
    expect(store.searchCalls[0]?.projectKey).toBeNull();
  });
});

describe("not logged in", () => {
  beforeEach(() => {
    ctx.store = async () => {
      throw new NotLoggedInError();
    };
  });

  it("serves search and get from the mirror when one exists", async () => {
    const notes = [
      makeNote({ slug: "retry", title: "Retry with jitter", project_key: APP, body_md: "jitter body" }),
      makeNote({ slug: "outbox", title: "Outbox", project_key: "_shared" }),
    ];
    const projects = [
      { key: "_shared", aliases: [], title: "Shared" },
      { key: APP, aliases: [], title: "app" },
    ];
    await writeMirror(ctx.mirrorDir, renderMirror({ projects, notes, links: [], attachments: [] }), async () => new Uint8Array());

    const search = await callTool(ctx, "brain_search", { query: "retry" });
    expect(search.isError).toBeUndefined();
    expect(out(search).split("\n")).toEqual([OFFLINE_NOTE, expect.stringContaining("Retry with jitter")]);

    const get = await callTool(ctx, "brain_get", { ids: [notes[0]!.id] });
    expect(get.isError).toBeUndefined();
    expect(out(get).startsWith(`${OFFLINE_NOTE}\n## Retry with jitter\n`)).toBe(true);
    expect(out(get)).toContain("jitter body");
  });

  it("reports the login error when there is no mirror", async () => {
    for (const [name, input] of [
      ["brain_search", { query: "retry" }],
      ["brain_get", { ids: ["x"] }],
    ] as const) {
      const result = await callTool(ctx, name, input);
      expect(result.isError, name).toBe(true);
      expect(out(result), name).toContain("not logged in");
    }
  });

  it("never saves, even with a mirror", async () => {
    await writeMirror(
      ctx.mirrorDir,
      renderMirror({ projects: [{ key: "_shared", aliases: [], title: "Shared" }], notes: [makeNote({ slug: "a", project_key: "_shared" })], links: [], attachments: [] }),
      async () => new Uint8Array(),
    );
    const result = await callTool(ctx, "brain_save", { raw_text: "idea" });
    expect(result.isError).toBe(true);
    expect(out(result)).toContain("not logged in");
    expect(store.captures).toEqual([]);
  });
});

describe("MCP server", () => {
  it("serves the tool list verbatim and calls handlers over a transport", async () => {
    const server = createMcpServer(ctx);
    const client = new Client({ name: "test", version: "0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const { tools } = await client.listTools();
    expect(tools).toEqual(TOOL_DEFINITIONS);
    const result = await client.callTool({ name: "brain_save", arguments: { raw_text: "via mcp" } });
    expect(result.isError).toBeUndefined();
    expect(store.captures[0]?.raw_text).toBe("via mcp");
    await client.close();
  });

  it("runs `brain mcp` over stdio", async () => {
    const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, "mcp"],
      env: { PATH: process.env.PATH ?? "", CORTEX_CONFIG_DIR: tempDir("cfg"), CORTEX_MIRROR_DIR: ctx.mirrorDir },
      stderr: "pipe",
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["brain_search", "brain_get", "brain_save"]);
      const result = await client.callTool({ name: "brain_get", arguments: { ids: ["x"] } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("brain login");
    } finally {
      await client.close();
    }
  }, 20_000);
});
