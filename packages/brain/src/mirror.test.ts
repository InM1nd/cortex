import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_INDEX_BYTES, utf8ByteLength } from "@cortex/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotLoggedInError, type Connection } from "./auth.ts";
import {
  GENERATED_COMMENT,
  parseNoteFile,
  projectDir,
  renderMirror,
  watchMirror,
  writeMirror,
  yamlScalar,
} from "./mirror.ts";
import { loadMirrorNotes } from "./offline.ts";
import type { AttachmentMeta, MirrorData, NoteDoc } from "./store.ts";
import { makeNote, tempDir } from "./test/fakes.ts";

const APP = "github.com/me/app";
const pdf = new TextEncoder().encode("%PDF-1.4 fake");
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function fixture(): MirrorData {
  const snippet = makeNote({
    id: "11111111-1111-4111-8111-111111111111",
    slug: "retry-with-jitter",
    project_key: APP,
    type: "snippet",
    title: "Retry with jitter",
    summary: "Exponential backoff: 2^n · base, ±20% jitter",
    tags: ["network", "retry"],
    body_md: "```ts\nconst delay = base * 2 ** n;\n```\n",
    source: { repo_key: APP, path: "src/retry.ts", commit: "abc123", blob_sha: "def456" },
    token_estimate: 10,
    updated_at: "2026-12-03T08:00:00.000Z",
  });
  const pattern = makeNote({
    id: "22222222-2222-4222-8222-222222222222",
    slug: "outbox-pattern",
    project_key: "_shared",
    type: "pattern",
    title: "Outbox pattern",
    summary: "Queue writes locally, flush when online",
    stale: true,
    updated_at: "2026-12-02T08:00:00.000Z",
  });
  const archived = makeNote({
    id: "33333333-3333-4333-8333-333333333333",
    slug: "old-idea",
    project_key: APP,
    type: "idea",
    status: "archived",
    summary: "No longer relevant",
  });
  const attachment: AttachmentMeta = {
    id: "44444444-4444-4444-8444-444444444444",
    note_id: snippet.id,
    filename: "spec.pdf",
    mime: "application/pdf",
    bytes: pdf.byteLength,
    sha256: sha(pdf),
    summary: "Retry RFC excerpt",
    status: "ready",
    storage_path: "u/44444444/spec.pdf",
    created_at: "2026-12-03T08:00:00.000Z",
  };
  return {
    projects: [
      { key: "_shared", aliases: [], title: "Shared" },
      { key: APP, aliases: ["github.com/fork/app"], title: "app" },
    ],
    notes: [snippet, pattern, archived],
    links: [{ from_id: snippet.id, to_id: pattern.id, kind: "derived_from", reason: "Extracted\nfrom it" }],
    attachments: [attachment],
  };
}

describe("renderMirror", () => {
  it("writes the exact frontmatter, generated marker, body and attachments footer", () => {
    const { files } = renderMirror(fixture());
    expect(files.get("me-app/snippet/retry-with-jitter.md")).toBe(
      [
        "---",
        "id: 11111111-1111-4111-8111-111111111111",
        "type: snippet",
        "project: github.com/me/app",
        "title: Retry with jitter",
        'summary: "Exponential backoff: 2^n · base, ±20% jitter"',
        "tags: [network, retry]",
        "status: active",
        "source: { repo: github.com/me/app, path: src/retry.ts, commit: abc123, blob_sha: def456 }",
        "links: [outbox-pattern]",
        "tokens: 10",
        "updated: 2026-12-03",
        "---",
        GENERATED_COMMENT,
        "",
        "```ts",
        "const delay = base * 2 ** n;",
        "```",
        "",
        "## Connections",
        "",
        "- → derived_from [[outbox-pattern]] Outbox pattern — Extracted from it",
        "",
        "## Attachments",
        "",
        "- [spec.pdf](../_assets/spec.pdf) — Retry RFC excerpt",
        "",
      ].join("\n"),
    );
  });

  it("omits source when the note has none and round-trips through the parser", () => {
    const { files } = renderMirror(fixture());
    const text = files.get("_shared/pattern/outbox-pattern.md") ?? "";
    expect(text).not.toContain("source:");
    const parsed = parseNoteFile(text);
    expect(parsed?.meta).toMatchObject({
      id: "22222222-2222-4222-8222-222222222222",
      project: "_shared",
      title: "Outbox pattern",
      tags: [],
      links: [],
    });
    expect(parsed?.body.trim()).toBe(
      "Body of outbox-pattern.\n\n## Connections\n\n- ← derived_from [[retry-with-jitter]] Retry with jitter — Extracted from it",
    );
  });

  it("sorts connections, hides the automatic wikilink reason and skips links to notes outside the mirror", () => {
    const data = fixture();
    const [snippet, pattern, archived] = data.notes as [NoteDoc, NoteDoc, NoteDoc];
    data.links = [
      { from_id: snippet.id, to_id: archived.id, kind: "relates", reason: "wikilink" },
      { from_id: pattern.id, to_id: snippet.id, kind: "supersedes", reason: null },
      { from_id: snippet.id, to_id: pattern.id, kind: "implements", reason: "Uses it" },
      { from_id: snippet.id, to_id: "99999999-9999-4999-8999-999999999999", kind: "relates", reason: null },
    ];
    const render = (links: MirrorData["links"]) => renderMirror({ ...data, links }).files.get("me-app/snippet/retry-with-jitter.md");
    expect(render(data.links)).toContain(
      [
        "## Connections",
        "",
        "- → implements [[outbox-pattern]] Outbox pattern — Uses it",
        "- → relates [[old-idea]] old-idea",
        "- ← supersedes [[outbox-pattern]] Outbox pattern",
        "",
        "## Attachments",
      ].join("\n"),
    );
    expect(render([...data.links].reverse())).toBe(render(data.links));
    expect(render([])).not.toContain("## Connections");
  });

  it("indexes active notes, routes archived ones to _archive.md and marks stale notes", () => {
    const { files } = renderMirror(fixture());
    const appIndex = files.get("me-app/_index.md") ?? "";
    expect(appIndex).toContain("- [[retry-with-jitter]] snippet — Exponential backoff: 2^n · base, ±20% jitter (~10 tok)");
    expect(appIndex).not.toContain("old-idea");
    expect(files.get("me-app/_archive.md")).toContain("- [[old-idea]] idea — No longer relevant");
    expect(files.get("_shared/_index.md")).toContain("- ⚠ [[outbox-pattern]] pattern — ");
    expect(files.get("INDEX.md")).toContain("- [app](me-app/_index.md) · `github.com/me/app` · 1 active");
    expect(files.has("me-app/idea/old-idea.md")).toBe(true);
  });

  it("keeps done notes as files and lists them in _done.md, out of _index.md", async () => {
    const data = fixture();
    const finished = makeNote({
      id: "55555555-5555-4555-8555-555555555555",
      slug: "ship-retry",
      project_key: APP,
      type: "task",
      status: "done",
      reuse_status: "proven",
      summary: "Retry shipped",
    });
    data.notes.push(finished, makeNote({ slug: "unassessed-task", project_key: APP, type: "task", status: "done" }));
    const { files } = renderMirror(data);
    const file = files.get("me-app/task/ship-retry.md") ?? "";
    expect(file).toContain("\nstatus: done\nreuse_status: proven\n");
    expect(files.get("me-app/task/unassessed-task.md")).not.toContain("reuse_status");
    const index = files.get("me-app/_index.md") ?? "";
    expect(index).toContain("1 active notes · 2 done: [_done.md](_done.md) · archived: [_archive.md](_archive.md)");
    expect(index).not.toContain("ship-retry");
    const done = files.get("me-app/_done.md") ?? "";
    expect(done).toContain("- [[ship-retry]] task — Retry shipped (~");
    expect(done).toContain(" · reuse: proven");
    expect(done).toContain("[[unassessed-task]]");
    expect(files.get("_shared/_done.md")).toBeDefined();
    expect(files.get("INDEX.md")).toContain("· `github.com/me/app` · 1 active");

    const dir = tempDir("mirror");
    await writeMirror(dir, { files, assets: [] }, async () => pdf);
    const loaded = await loadMirrorNotes(dir);
    expect(loaded.map((n) => n.slug).sort()).toEqual(["old-idea", "outbox-pattern", "retry-with-jitter", "ship-retry", "unassessed-task"]);
    expect(loaded.find((n) => n.slug === "ship-retry")?.status).toBe("done");
  });

  it("is deterministic", () => {
    const a = renderMirror(fixture());
    const b = renderMirror({ ...fixture(), notes: [...fixture().notes].reverse() });
    expect([...a.files]).toEqual([...b.files]);
  });

  it("caps INDEX.md and _index.md at 10,000 bytes with an omission notice", () => {
    const projects = Array.from({ length: 400 }, (_, i) => ({
      key: `github.com/owner-${i}/repository-with-a-long-name-${i}`,
      aliases: [],
      title: `Проект номер ${i} с длинным названием`,
    }));
    const notes = Array.from({ length: 600 }, (_, i) =>
      makeNote({
        slug: `note-${String(i).padStart(4, "0")}`,
        project_key: projects[0]?.key ?? null,
        summary: `Длинное описание заметки ${i}, которое занимает много байт в UTF-8 — ${"ж".repeat(40)}`,
        updated_at: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
      }),
    );
    const { files } = renderMirror({ projects, notes, links: [], attachments: [] });
    const index = files.get("INDEX.md") ?? "";
    const projectIndex = files.get(`${projectDir(projects[0]?.key ?? null)}/_index.md`) ?? "";
    expect(utf8ByteLength(index)).toBeLessThanOrEqual(MAX_INDEX_BYTES);
    expect(utf8ByteLength(projectIndex)).toBeLessThanOrEqual(MAX_INDEX_BYTES);
    expect(index).toMatch(/_\d+ more projects omitted \(index capped at 10000 bytes\)\._\n$/);
    expect(projectIndex).toMatch(/_\d+ more notes omitted/);
    // Newest first.
    const firstLine = projectIndex.split("\n").find((l) => l.startsWith("- "));
    expect(firstLine).toContain("note-0027");
  });

  it("quotes ambiguous YAML scalars", () => {
    expect(yamlScalar("plain words")).toBe("plain words");
    expect(yamlScalar("true")).toBe('"true"');
    expect(yamlScalar("123")).toBe('"123"');
    expect(yamlScalar("2026-01-01")).toBe('"2026-01-01"');
    expect(yamlScalar("a: b")).toBe('"a: b"');
    expect(yamlScalar("")).toBe('""');
  });
});

describe("writeMirror", () => {
  it("skips assets whose sha256 matches, prunes removed notes and keeps user files", async () => {
    const dir = tempDir("mirror");
    const downloads: string[] = [];
    const download = async (path: string) => {
      downloads.push(path);
      return pdf;
    };

    const first = await writeMirror(dir, renderMirror(fixture()), download);
    expect(first.downloaded).toBe(1);
    expect(readFileSync(join(dir, "me-app/_assets/spec.pdf"))).toEqual(Buffer.from(pdf));

    mkdirSync(join(dir, "me-app/idea"), { recursive: true });
    writeFileSync(join(dir, "me-app/my-notes.txt"), "mine");
    writeFileSync(join(dir, "me-app/idea/personal.md"), "mine too");

    const data = fixture();
    data.notes = data.notes.filter((n) => n.slug !== "old-idea");
    const second = await writeMirror(dir, renderMirror(data), download);
    expect(second.downloaded).toBe(0);
    expect(second.assetsSkipped).toBe(1);
    expect(second.written).toBe(1); // only me-app/_archive.md changed
    expect(second.pruned).toBe(1);
    expect(existsSync(join(dir, "me-app/idea/old-idea.md"))).toBe(false);
    expect(readFileSync(join(dir, "me-app/my-notes.txt"), "utf8")).toBe("mine");
    expect(readFileSync(join(dir, "me-app/idea/personal.md"), "utf8")).toBe("mine too");

    // A locally modified asset no longer matches its sha256 and is fetched again.
    writeFileSync(join(dir, "me-app/_assets/spec.pdf"), "tampered");
    const third = await writeMirror(dir, renderMirror(data), download);
    expect(third.downloaded).toBe(1);
    expect(third.written).toBe(0);
    expect(downloads).toEqual(["u/44444444/spec.pdf", "u/44444444/spec.pdf"]);
  });

  it("removes directories it emptied", async () => {
    const dir = tempDir("mirror");
    const noop = async () => pdf;
    await writeMirror(dir, renderMirror(fixture()), noop);
    const data = fixture();
    data.notes = data.notes.filter((n) => n.slug !== "old-idea");
    await writeMirror(dir, renderMirror(data), noop);
    expect(existsSync(join(dir, "me-app/idea"))).toBe(false);
  });
});

describe("watchMirror", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A connection whose queries fail (sync logs and carries on) and whose channel records its handler. */
  function fakeConnection() {
    const calls = { removeChannel: 0, disconnect: 0, setAuth: 0 };
    let onChange = () => {};
    let subscribed = false;
    const channel = {
      on(_event: string, _filter: unknown, handler: () => void) {
        onChange = handler;
        return channel;
      },
      subscribe() {
        subscribed = true;
        return channel;
      },
    };
    const client = {
      from() {
        throw new Error("query failed");
      },
      channel: () => channel,
      removeChannel: async () => {
        calls.removeChannel++;
      },
      realtime: {
        setAuth: () => {
          calls.setAuth++;
        },
        disconnect: () => {
          calls.disconnect++;
        },
      },
    };
    const connection = { session: { accessToken: "t" }, client } as unknown as Connection;
    return { connection, calls, change: () => onChange(), subscribed: () => subscribed };
  }

  const until = async (ready: () => boolean) => {
    while (!ready()) await new Promise((resolve) => setTimeout(resolve, 5));
  };

  it("rejects with NotLoggedInError when the first connect needs a login", async () => {
    const logs: string[] = [];
    const connect = async (): Promise<Connection> => {
      throw new NotLoggedInError();
    };
    await expect(watchMirror(connect, tempDir("mirror"), { log: (l) => logs.push(l) })).rejects.toBeInstanceOf(NotLoggedInError);
    expect(logs.some((l) => l.includes("not logged in"))).toBe(true);
  });

  it("tears down and rejects when a later sync loses the session", async () => {
    const fake = fakeConnection();
    let loggedOut = false;
    const connect = async () => {
      if (loggedOut) throw new NotLoggedInError();
      return fake.connection;
    };
    const watching = watchMirror(connect, tempDir("mirror"), { debounceMs: 0, log: () => {} });
    await until(fake.subscribed);
    loggedOut = true;
    fake.change();
    await expect(watching).rejects.toBeInstanceOf(NotLoggedInError);
    expect(fake.calls).toMatchObject({ removeChannel: 1, disconnect: 1 });
  });

  it("tears down and rejects when the periodic token refresh loses the session", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const fake = fakeConnection();
    let loggedOut = false;
    const connect = async () => {
      if (loggedOut) throw new NotLoggedInError();
      return fake.connection;
    };
    const watching = watchMirror(connect, tempDir("mirror"), { log: () => {} });
    await until(fake.subscribed);
    vi.advanceTimersByTime(30_000);
    await until(() => fake.calls.setAuth > 0);
    loggedOut = true;
    vi.advanceTimersByTime(30_000);
    await expect(watching).rejects.toBeInstanceOf(NotLoggedInError);
    expect(fake.calls).toMatchObject({ removeChannel: 1, disconnect: 1 });
  });

  it("keeps watching through other failures until aborted", async () => {
    const fake = fakeConnection();
    const controller = new AbortController();
    const logs: string[] = [];
    const watching = watchMirror(async () => fake.connection, tempDir("mirror"), {
      debounceMs: 0,
      log: (l) => logs.push(l),
      signal: controller.signal,
    });
    await until(fake.subscribed);
    controller.abort();
    await expect(watching).resolves.toBeUndefined();
    expect(logs).toContain("mirror: sync failed: query failed");
  });
});
