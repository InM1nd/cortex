import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { estimateTokens, utf8ByteLength, type LinkKind } from "@cortex/core";
import { beforeEach, describe, expect, it } from "vitest";
import { NotLoggedInError } from "./auth.ts";
import { OfflineError } from "./config.ts";
import { createMcpServer } from "./mcp.ts";
import { renderMirror, writeMirror } from "./mirror.ts";
import { resetProjectRegistry } from "./repo.ts";
import { FakeStore, makeNote, makeRepo, tempDir, type FakeNote } from "./test/fakes.ts";
import { callTool, OFFLINE_NOTE, packForAgent, TOOL_DEFINITIONS, type ToolContext, type ToolResult } from "./tools.ts";

const APP = "github.com/me/app";
const TOOL_NAMES = [
  "brain_search",
  "brain_get",
  "brain_save",
  "brain_create_project",
  "brain_update_status",
  "brain_link",
  "brain_unlink",
  "brain_get_graph",
  "brain_secret_list",
  "brain_secret_save",
  "brain_secret_write",
];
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
  it("exposes exactly these tools within a 1400-token budget", () => {
    expect(TOOL_DEFINITIONS.map((t) => t.name)).toEqual(TOOL_NAMES);
    expect(estimateTokens(JSON.stringify(TOOL_DEFINITIONS))).toBeLessThanOrEqual(1400);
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

  it("does not match an offline note by the titles of its connections", async () => {
    const hub = makeNote({ slug: "hub", title: "Hub", project_key: APP, body_md: "Text.\n\n## Connections\n\nMy own giraffe section" });
    const zebra = makeNote({ slug: "zebra", title: "Zebra", project_key: APP });
    const links = [{ from_id: hub.id, to_id: zebra.id, kind: "implements" as const, reason: "Quokka" }];
    const projects = [{ key: APP, aliases: [], title: "app" }];
    await writeMirror(ctx.mirrorDir, renderMirror({ projects, notes: [hub, zebra], links, attachments: [] }), async () => new Uint8Array());
    store.offline = true;
    const search = async (query: string) => out(await callTool(ctx, "brain_search", { query })).split("\n").slice(1);
    expect(await search("zebra")).toEqual([expect.stringContaining(zebra.id)]);
    expect(await search("quokka")).toEqual(["no results"]);
    expect(await search("giraffe")).toEqual([expect.stringContaining(hub.id)]);
    expect(out(await callTool(ctx, "brain_get", { ids: [hub.id] }))).toContain("→ implements [[zebra]] Zebra — Quokka");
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
    expect(out(await callTool(ctx, "brain_save", { ...harvest, body_md: "Use `retry()` v2." }))).toMatch(/^updated active /);
    expect(store.notes).toHaveLength(1);
    expect(store.notes[0]).toMatchObject({ status: "active", body_md: "Use `retry()` v2." });
  });

  it("applies an explicit status and otherwise keeps the stored one", async () => {
    expect(out(await callTool(ctx, "brain_save", { ...harvest, status: "active" }))).toMatch(/^saved active /);
    expect(out(await callTool(ctx, "brain_save", harvest))).toMatch(/^unchanged /);
    expect(out(await callTool(ctx, "brain_save", { ...harvest, status: "active" }))).toMatch(/^unchanged /);
    // Same content, another status: not "unchanged".
    expect(out(await callTool(ctx, "brain_save", { ...harvest, status: "draft" }))).toMatch(/^updated draft /);
    expect(store.notes[0]?.status).toBe("draft");
    expect((await callTool(ctx, "brain_save", { ...harvest, status: "archived" })).isError).toBe(true);
  });

  it("keeps the stored tags when an update omits them and replaces them when it does not", async () => {
    const { tags: _tags, ...untagged } = harvest;
    await callTool(ctx, "brain_save", harvest);
    expect(out(await callTool(ctx, "brain_save", untagged))).toMatch(/^unchanged /);
    expect(out(await callTool(ctx, "brain_save", { ...untagged, body_md: "v2" }))).toMatch(/^updated /);
    expect(store.notes[0]).toMatchObject({ body_md: "v2", tags: ["network"] });
    await callTool(ctx, "brain_save", { ...untagged, body_md: "v2", reuse: "proven", project: APP });
    expect(store.notes[0]?.tags).toEqual(["network", "proven"]);
    await callTool(ctx, "brain_save", { ...harvest, tags: ["retry"] });
    expect(store.notes[0]?.tags).toEqual(["retry"]);
    await callTool(ctx, "brain_save", { ...harvest, tags: [] });
    expect(store.notes[0]?.tags).toEqual([]);
    expect(store.notes).toHaveLength(1);
  });

  it("saves a new note without tags as untagged", async () => {
    await callTool(ctx, "brain_save", { title: "Plain", body_md: "x" });
    expect(store.notes[0]?.tags).toEqual([]);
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

describe("connections", () => {
  let hub: FakeNote;
  let shared: FakeNote;
  const link = (from: FakeNote, to: FakeNote, kind: LinkKind, reason: string | null = null) =>
    store.links.push({ from_id: from.id, to_id: to.id, kind, reason, confirmed: true, created_by: "user" });
  const summary = () => store.links.map((l) => [store.notes.find((n) => n.id === l.to_id)?.slug, l.kind, l.reason]);

  beforeEach(() => {
    store.projects.push({ key: APP, aliases: ["github.com/fork/app"], title: "App" });
    hub = makeNote({ slug: "app-card", title: "App card", type: "project", project_key: APP });
    shared = makeNote({ slug: "outbox", title: "Outbox", project_key: "_shared", status: "draft" });
    store.notes.push(hub, shared);
  });

  describe("wikilinks in brain_save", () => {
    const save = (body_md: string, extra = {}) =>
      callTool(ctx, "brain_save", { title: "Retry", dedupe_key: "retry", body_md, project: APP, ...extra }).then(out);

    it("links resolved slugs, ignores code and reports what is missing", async () => {
      const result = await save("See [[outbox]] and [[app-card|the card]], [[nope]].\n```toml\n[[bin]]\n```\n`[[code]]`");
      expect(result.split("\n")[1]).toBe("wikilinks: 2 linked; not found or ambiguous: [[nope]]");
      expect(store.links).toMatchObject([
        { to_id: shared.id, kind: "relates", reason: "wikilink", created_by: "agent", confirmed: true },
        { to_id: hub.id, kind: "relates", reason: "wikilink" },
      ]);
    });

    it("links a target created after the note, though the note itself is unchanged", async () => {
      await save("[[later]]");
      store.notes.push(makeNote({ slug: "later", project_key: APP }));
      expect(await save("[[later]]")).toMatch(/^unchanged .*\nwikilinks: 1 linked$/);
      expect(store.links).toHaveLength(1);
    });

    it("never replaces a more precise reason, and only adds by default", async () => {
      await save("[[outbox]]");
      store.links[0]!.reason = "Shares the flush loop";
      await save("[[outbox]] [[app-card]]");
      await save("no links now");
      expect(summary()).toEqual([
        ["outbox", "relates", "Shares the flush loop"],
        ["app-card", "relates", "wikilink"],
      ]);
    });

    it("replace_links drops only automatic links that left the body", async () => {
      await save("[[outbox]] [[app-card]]");
      const note = store.notes.find((n) => n.slug === "retry")!;
      const [manual, plain, incoming] = ["manual", "plain", "incoming"].map((slug) => makeNote({ slug, project_key: APP }));
      store.notes.push(manual!, plain!, incoming!);
      link(note, manual!, "relates", "Chosen by hand");
      link(note, plain!, "relates");
      link(note, plain!, "implements");
      link(incoming!, note, "relates", "wikilink");
      expect((await save("[[outbox]]", { replace_links: true })).split("\n")[1]).toBe("wikilinks: 1 linked; 2 removed");
      expect(summary()).toEqual([
        ["outbox", "relates", "wikilink"],
        ["manual", "relates", "Chosen by hand"],
        ["plain", "implements", null],
        ["retry", "relates", "wikilink"],
      ]);
      expect((await save("nothing", { replace_links: true })).split("\n")[1]).toBe("wikilinks: 0 linked; 1 removed");
    });

    it("still reports the note as saved when links fail", async () => {
      store.linksBroken = true;
      const result = await callTool(ctx, "brain_save", { title: "T", body_md: "[[outbox]]", project: APP });
      expect(result.isError).toBeUndefined();
      expect(out(result)).toMatch(/^saved draft .*\nwarning: note saved, but wikilinks were not synced \(links unavailable\)/);
    });
  });

  describe("brain_get", () => {
    it("renders both directions with kind, slug, title, meaningful reason and id", async () => {
      link(hub, shared, "implements", "Uses the queue");
      link(shared, hub, "relates", "wikilink");
      const text = out(await callTool(ctx, "brain_get", { ids: [hub.id] }));
      expect(text).toContain(
        ["Connections:", `→ implements [[outbox]] Outbox — Uses the queue · ${shared.id}`, `← relates [[outbox]] Outbox · ${shared.id}`].join("\n"),
      );
      expect(out(await callTool(ctx, "brain_get", { ids: [shared.id] }))).toContain("→ relates [[app-card]] App card ·");
    });

    it("caps the list so a hub still fits, and omits it for a note without live links", async () => {
      expect(out(await callTool(ctx, "brain_get", { ids: [hub.id] }))).not.toContain("Connections:");
      for (let i = 0; i < 30; i++) {
        const note = makeNote({ slug: `n-${i}`, project_key: APP });
        store.notes.push(note);
        link(note, hub, "derived_from");
      }
      expect(out(await callTool(ctx, "brain_get", { ids: [hub.id] }))).toContain("… 5 more, see brain_get_graph");
    });
  });

  describe("brain_link and brain_unlink", () => {
    it("links from top-level fields or an array, updates the reason and keeps it when omitted", async () => {
      const one = { from_id: hub.id, to_id: shared.id, kind: "implements" };
      expect(out(await callTool(ctx, "brain_link", { ...one, reason: "First" }))).toBe(
        "1 link(s) in place, 1 new or changed\napp-card -> [implements] -> outbox",
      );
      await callTool(ctx, "brain_link", { links: [{ ...one, reason: "Second" }, { from_id: shared.id, to_id: hub.id, kind: "relates" }] });
      expect(out(await callTool(ctx, "brain_link", { links: [one] }))).toContain("0 new or changed");
      expect(summary()).toEqual([
        ["outbox", "implements", "Second"],
        ["app-card", "relates", null],
      ]);
    });

    it("rejects self links, unknown or trashed notes, bad kinds and empty input before writing", async () => {
      const trashed = makeNote({ slug: "gone", deleted_at: "2026-12-01T00:00:00.000Z" });
      store.notes.push(trashed);
      const cases = [
        [{ from_id: hub.id, to_id: hub.id, kind: "relates" }, "cannot link to itself"],
        [{ from_id: hub.id, to_id: trashed.id, kind: "relates" }, `not found, nothing linked: ${trashed.id}`],
        [{ from_id: hub.id, to_id: shared.id, kind: "likes" }, "kind"],
        [{ from_id: hub.id, to_id: shared.id }, "kind"],
        [{ links: [] }, "invalid arguments"],
        [{}, "invalid arguments"],
      ] as const;
      for (const [args, message] of cases) {
        const result = await callTool(ctx, "brain_link", args);
        expect(result.isError, JSON.stringify(args)).toBe(true);
        expect(out(result)).toContain(message);
      }
      expect(store.links).toEqual([]);
    });

    it("unlinks one kind, or every kind in that direction", async () => {
      link(hub, shared, "implements", "a");
      link(hub, shared, "relates", "b");
      link(hub, shared, "supersedes", "c");
      link(shared, hub, "relates", "d");
      const ends = { from_id: hub.id, to_id: shared.id };
      expect(out(await callTool(ctx, "brain_unlink", { ...ends, kind: "implements" }))).toBe("removed 1 link(s)");
      expect(out(await callTool(ctx, "brain_unlink", { links: [ends] }))).toBe("removed 2 link(s)");
      expect(out(await callTool(ctx, "brain_unlink", ends))).toBe("no matching links");
      expect(summary()).toEqual([["app-card", "relates", "d"]]);
    });
  });

  it("brain_update_status moves live notes and names the ones it did not find", async () => {
    const missing = "dddddddd-0000-4000-8000-000000000000";
    expect(out(await callTool(ctx, "brain_update_status", { ids: [hub.id, shared.id, missing], status: "archived" }))).toBe(
      `2 note(s) now archived\nnot found: ${missing}`,
    );
    expect([hub.status, shared.status]).toEqual(["archived", "archived"]);
    expect((await callTool(ctx, "brain_update_status", { ids: [missing], status: "active" })).isError).toBe(true);
    expect((await callTool(ctx, "brain_update_status", { ids: [hub.id], status: "inbox" })).isError).toBe(true);
  });

  describe("brain_create_project", () => {
    it("creates a project and its card once", async () => {
      const input = { key: "github.com/me/new", title: "New", summary: "A thing", stack: ["ts"], create_card: true };
      const first = out(await callTool(ctx, "brain_create_project", input));
      expect(first).toMatch(/^created project github\.com\/me\/new\ncard: saved active .+ · new$/);
      expect(store.notes.at(-1)).toMatchObject({ type: "project", status: "active", project_key: input.key, summary: "A thing" });
      const count = store.notes.length;
      expect(out(await callTool(ctx, "brain_create_project", input))).toMatch(/^updated project .*\ncard exists: /);
      expect(store.notes).toHaveLength(count);
    });

    it.each([{ status: "archived" as const }, { deleted_at: "2026-12-01T00:00:00.000Z" }])("restores a card with %o and keeps its text", async (state) => {
      const input = { key: "github.com/me/new", title: "New", create_card: true };
      await callTool(ctx, "brain_create_project", input);
      const card = store.notes.at(-1)!;
      Object.assign(card, { body_md: "Written by hand", tags: ["mine"] }, state);
      const count = store.notes.length;
      expect(out(await callTool(ctx, "brain_create_project", input))).toContain(`card restored: ${card.id}`);
      expect(card).toMatchObject({ body_md: "Written by hand", tags: ["mine"], status: "active", deleted_at: null });
      expect(store.notes).toHaveLength(count);
    });

    it("updates the project behind an alias, keeps omitted fields and adds aliases", async () => {
      Object.assign(store.projects[1]!, { summary: "Old" });
      const result = await callTool(ctx, "brain_create_project", { key: "github.com/fork/app", title: "App 2", aliases: ["github.com/x/app"] });
      expect(out(result)).toBe(`updated project ${APP}`);
      expect(store.projects[1]).toMatchObject({
        key: APP,
        title: "App 2",
        summary: "Old",
        aliases: ["github.com/fork/app", "github.com/x/app"],
      });
      expect(store.projects).toHaveLength(2);
    });

    it("rejects the wildcard key and an alias another project owns", async () => {
      expect((await callTool(ctx, "brain_create_project", { key: "*", title: "All" })).isError).toBe(true);
      const taken = await callTool(ctx, "brain_create_project", { key: "github.com/me/b", title: "B", aliases: ["github.com/fork/app"] });
      expect(out(taken)).toContain(`already belongs to project ${APP}`);
      expect(store.projects).toHaveLength(2);
    });
  });

  describe("brain_get_graph", () => {
    beforeEach(() => {
      for (let i = 0; i < 3; i++) {
        const note = makeNote({ slug: `n-${i}`, title: `N ${i}`, project_key: APP });
        store.notes.push(note);
        link(note, shared, "relates", i === 0 ? "Same queue" : "wikilink");
      }
      link(shared, hub, "derived_from");
    });

    it("maps projects, hubs and links", async () => {
      expect(out(await callTool(ctx, "brain_get_graph", {}))).toBe(
        [
          "Projects (2):",
          "_shared · 1 notes · card: none",
          `${APP} · App · aliases: github.com/fork/app · 4 notes · card: ${hub.id}`,
          "",
          "Hubs (2):",
          `${hub.id} · project · ${APP} · app-card — App card (1 links)`,
          `${shared.id} · note (draft) · _shared · outbox — Outbox (4 links)`,
          "",
          "Links (4):",
          "n-0 -> [relates] -> outbox (Same queue)",
          "n-1 -> [relates] -> outbox",
          "n-2 -> [relates] -> outbox",
          "outbox -> [derived_from] -> app-card",
        ].join("\n"),
      );
    });

    it("narrows by project alias, hubs, links and limit", async () => {
      const alias = out(await callTool(ctx, "brain_get_graph", { project: "github.com/fork/app", hubs_only: true }));
      expect(alias).toContain("Projects (1):");
      expect(alias).toContain("Hubs (1):");
      expect(alias).toContain("Links (0):");
      expect(out(await callTool(ctx, "brain_get_graph", { hubs_only: true }))).toMatch(/Links \(1\):\noutbox -> \[derived_from\] -> app-card$/);
      expect(out(await callTool(ctx, "brain_get_graph", { include_links: false }))).not.toContain("Links (");
      expect(out(await callTool(ctx, "brain_get_graph", { limit: 1 }))).toContain("Links (4):\nn-0 -> [relates] -> outbox (Same queue)\n… 3 more, raise limit");
      expect((await callTool(ctx, "brain_get_graph", { project: "nope" })).isError).toBe(true);
    });
  });
});

describe("credential redaction in callTool", () => {
  it("redacts every kind of error but returns note bodies verbatim", async () => {
    const secret = "Bearer abc.def-secret";
    for (const error of [new Error(`failed: ${secret}`), new OfflineError(`failed: ${secret}`)]) {
      const failing = { ...ctx, store: async () => Promise.reject(error) };
      const result = await callTool(failing, "brain_save", { raw_text: "x" });
      expect(result.isError).toBe(true);
      expect(out(result)).toContain("Bearer [REDACTED]");
      expect(out(result)).not.toContain("secret");
    }
    const note = makeNote({ slug: "auth", body_md: "`Authorization: Bearer ${token}`" });
    store.notes.push(note);
    expect(out(await callTool(ctx, "brain_get", { ids: [note.id] }))).toContain("Bearer ${token}");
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
      env: { PATH: process.env.PATH ?? "", CORTEX_CONFIG_DIR: tempDir("cfg"), CORTEX_MIRROR_DIR: ctx.mirrorDir, CORTEX_SECRET_BACKEND: "file" },
      stderr: "pipe",
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(TOOL_NAMES);
      const result = await client.callTool({ name: "brain_get", arguments: { ids: ["x"] } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("brain login");
    } finally {
      await client.close();
    }
  }, 20_000);
});
