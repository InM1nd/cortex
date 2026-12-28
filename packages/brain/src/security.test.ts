import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { estimateTokens, validateServerUrl } from "@cortex/core";
import { describe, expect, it } from "vitest";
import { configPath, readSession, sessionPath, writeSession, type Session } from "./auth.ts";
import { errorMessage, redactSecrets } from "./config.ts";
import { containedPath, projectDir, renderMirror, safeFileName, writeMirror } from "./mirror.ts";
import { loadMirrorNotes, searchMirrorNotes } from "./offline.ts";
import { credentialsPath } from "./secretStore.ts";
import type { AttachmentMeta, MirrorData } from "./store.ts";
import { makeNote, tempDir } from "./test/fakes.ts";
import { cleanFileName, readLocalFile, TOOL_DEFINITIONS, UserError } from "./tools.ts";

const EVIL = [
  "../../.ssh/authorized_keys",
  "..",
  "../",
  "/etc/passwd",
  "foo\0bar",
  "a/../../b",
  "..\\..\\windows\\system32",
  "\u0000\u001f..",
  "./../x",
];

const insideRoot = (root: string, rel: string) => {
  const full = containedPath(root, rel);
  return full !== null && !relative(root, full).startsWith("..");
};

describe("mirror path containment", () => {
  it("containedPath rejects everything that leaves the root", () => {
    const root = tempDir("contain");
    for (const rel of ["../x", "../../etc/passwd", "/etc/passwd", "a/../../x", "", ".", "a/..", "x\0y"]) {
      expect(containedPath(root, rel), rel).toBeNull();
    }
    expect(containedPath(root, "me-app/note/x.md")).toBe(join(root, "me-app", "note", "x.md"));
    expect(containedPath(root, "a/../b.md")).toBe(join(root, "b.md"));
  });

  it("projectDir and safeFileName turn malicious values into one plain segment", () => {
    for (const value of [...EVIL, "github.com/../../x", "github.com/me/../../../etc"]) {
      const dir = projectDir(value);
      expect(dir, value).not.toContain("/");
      expect(dir, value).not.toContain("..");
      const name = safeFileName(value);
      expect(name, value).not.toMatch(/[\\/\0]/);
      expect(name.startsWith("."), value).toBe(false);
      expect(name.length).toBeGreaterThan(0);
    }
  });

  it("renders malicious slugs, types, project keys and filenames inside the mirror", async () => {
    const root = tempDir("evil-mirror");
    const mirror = join(root, "brain");
    const notes = EVIL.map((slug, i) =>
      makeNote({
        id: `00000000-0000-4000-8000-0000000000${String(10 + i)}`,
        slug,
        title: `evil ${i}`,
        type: (i % 2 === 0 ? "../../etc" : "note") as "note",
        project_key: i % 3 === 0 ? "../../outside" : null,
      }),
    );
    const attachments: AttachmentMeta[] = EVIL.map((filename, i) => ({
      id: `aaaaaaaa-0000-4000-8000-0000000000${String(10 + i)}`,
      note_id: notes[i]!.id,
      filename,
      mime: "text/plain",
      bytes: 1,
      sha256: null,
      summary: null,
      status: "ready",
      storage_path: `u/${i}`,
      created_at: "2026-12-03T08:00:00.000Z",
    }));
    const data: MirrorData = {
      projects: [{ key: "../../outside", aliases: [], title: "evil" }],
      notes,
      links: [],
      attachments,
    };
    const rendered = renderMirror(data);
    for (const rel of [...rendered.files.keys(), ...rendered.assets.map((a) => a.path)]) {
      expect(insideRoot(mirror, rel), rel).toBe(true);
    }
    const stats = await writeMirror(mirror, rendered, async () => new Uint8Array([120]));
    expect(stats.assetErrors).toEqual([]);
    // Nothing was written beside the mirror directory.
    expect(existsSync(join(root, ".ssh"))).toBe(false);
    expect(existsSync(join(root, "outside"))).toBe(false);
    expect(existsSync(join(root, "etc"))).toBe(false);

    // Offline search over the written mirror still finds the notes, all from inside the mirror.
    const loaded = await loadMirrorNotes(mirror);
    expect(loaded.length).toBe(notes.length);
    expect(searchMirrorNotes(loaded, { query: "evil", projectKeys: null, limit: 50 }).length).toBe(notes.length);
  });

  it("writeMirror skips rendered paths and manifest entries that escape the root", async () => {
    const root = tempDir("escape");
    const mirror = join(root, "brain");
    mkdirSync(mirror);
    writeFileSync(join(root, "victim.txt"), "keep me");
    // A tampered manifest lists a file outside the mirror for pruning.
    writeFileSync(join(mirror, ".cortex-mirror.json"), JSON.stringify({ version: 1, files: ["../victim.txt", "/etc/hostname"] }));
    const stats = await writeMirror(
      mirror,
      {
        files: new Map([["../escape.md", "x"], ["ok/note.md", "fine"]]),
        assets: [{ path: "../../asset.bin", storagePath: "u/x", sha256: null, bytes: 1 }],
      },
      async () => new Uint8Array([1]),
    );
    expect(existsSync(join(root, "escape.md"))).toBe(false);
    expect(existsSync(join(root, "..", "asset.bin"))).toBe(false);
    expect(readFileSync(join(root, "victim.txt"), "utf8")).toBe("keep me");
    expect(readFileSync(join(mirror, "ok", "note.md"), "utf8")).toBe("fine");
    expect(stats.assetErrors).toHaveLength(2);
    expect(stats.pruned).toBe(0);
  });
});

describe("brain_save file_path safety", () => {
  const cwd = tempDir("files");
  writeFileSync(join(cwd, "spec.pdf"), "%PDF");
  writeFileSync(join(cwd, "empty.txt"), "");

  const rejects = async (path: string, message: RegExp) => {
    const error = await readLocalFile(cwd, path).catch((e: unknown) => e);
    expect(error, path).toBeInstanceOf(UserError);
    expect(String((error as Error).message), path).toMatch(message);
  };

  it("accepts a regular file and returns a clean basename", async () => {
    const file = await readLocalFile(cwd, "spec.pdf");
    expect(file.filename).toBe("spec.pdf");
    expect(file.mime).toBe("application/pdf");
  });

  it("rejects symlinks, directories, devices, empty, oversized and NUL paths", async () => {
    symlinkSync(join(cwd, "spec.pdf"), join(cwd, "link.pdf"));
    await rejects("link.pdf", /symlink/);
    await rejects(".", /not a regular file/);
    if (existsSync("/dev/null")) await rejects("/dev/null", /not a regular file/);
    await rejects("empty.txt", /empty/);
    writeFileSync(join(cwd, "huge.bin"), "");
    truncateSync(join(cwd, "huge.bin"), 25 * 1024 * 1024 + 1);
    await rejects("huge.bin", /25 MB/);
    await rejects("spec.pdf\0.txt", /NUL/);
    await rejects("missing.pdf", /not found/);
  });

  it("refuses credential files an injected prompt might ask for", async () => {
    mkdirSync(join(cwd, ".ssh"));
    mkdirSync(join(cwd, ".config", "cortex"), { recursive: true });
    for (const name of [".ssh/notes.txt", ".env", ".env.local", "id_ed25519", "server.pem", "release.keystore", "session.json", ".credentials", ".config/cortex/config.json"]) {
      writeFileSync(join(cwd, name), "secret");
      await rejects(name, /credential/);
    }
  });

  it("cleanFileName strips directories and control characters", () => {
    expect(cleanFileName("../../etc/pass\u0000wd\u001b[31m")).toBe("passwd[31m");
    expect(cleanFileName("/tmp/\u0007")).toBe("file");
  });
});

describe("login URL and session file", () => {
  const session = (url: string): Session => ({
    url,
    anonKey: "anon",
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: 0,
    userId: "u",
    email: null,
  });

  it("brain login accepts only https (or http on localhost)", () => {
    expect(validateServerUrl("https://cortex.example.ts.net:8443").ok).toBe(true);
    expect(validateServerUrl("http://127.0.0.1:54321").ok).toBe(true);
    for (const url of ["http://cortex.example.com", "javascript:alert(1)", "file:///etc/passwd", "https://u:p@host"]) {
      expect(validateServerUrl(url).ok, url).toBe(false);
    }
  });

  it("writes credentials and config as 0600 in a 0700 directory and tightens loose files on read", async () => {
    const dir = join(tempDir("session"), "cortex");
    await writeSession(dir, session("https://cortex.example.ts.net:8443"));
    const files = [credentialsPath(dir), configPath(dir)];
    for (const file of files) expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const file of files) chmodSync(file, 0o644);
    expect((await readSession(dir))?.url).toBe("https://cortex.example.ts.net:8443");
    for (const file of files) expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("ignores a session file pointing at a cleartext or non-http server", async () => {
    for (const url of ["http://evil.example.com", "javascript:alert(1)"]) {
      const dir = join(tempDir("session-bad"), "cortex");
      mkdirSync(dir, { recursive: true });
      writeFileSync(sessionPath(dir), JSON.stringify(session(url)), { mode: 0o600 });
      expect(await readSession(dir), url).toBeNull();
      writeFileSync(credentialsPath(dir), JSON.stringify({ accessToken: "a", refreshToken: "r" }));
      writeFileSync(configPath(dir), JSON.stringify({ ...session(url), storageBackend: "file" }));
      expect(await readSession(dir), url).toBeNull();
    }
  });
});

describe("redactSecrets", () => {
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ1c2VyLTEifQ", "c2lnbmF0dXJl_-x"].join(".");

  it("removes JWTs, bearer tokens and token fields, whole or cut off", () => {
    const cases = [
      `bad token ${jwt}`,
      `cut ${jwt.slice(0, 35)}`,
      "Authorization: Bearer opaque-token/+=",
      '{"access_token": "opaque-token", "x": 1}',
      '{"refreshToken":"opaque-token',
      JSON.stringify({ body: JSON.stringify({ refresh_token: "opaque-token" }) }),
      '{"accessToken":"opaque\\"-token"}',
    ];
    for (const text of cases) {
      const clean = redactSecrets(text);
      expect(clean, text).toContain("[REDACTED]");
      expect(clean, text).not.toMatch(/eyJ|opaque|-token/);
      expect(redactSecrets(clean), text).toBe(clean);
    }
    expect(redactSecrets('{"access_token": "opaque-token", "x": 1}')).toBe('{"access_token": "[REDACTED]", "x": 1}');
  });

  it("leaves ordinary text alone and covers every kind of thrown value", () => {
    expect(redactSecrets("unknown project \"a\"; retry later")).toBe('unknown project "a"; retry later');
    for (const thrown of [new Error(jwt), { message: jwt }, jwt]) expect(errorMessage(thrown)).toBe("[REDACTED]");
  });
});

describe("MCP surface", () => {
  it("keeps the tool schemas within 1400 tokens", () => {
    expect(TOOL_DEFINITIONS.map((t) => t.name).sort()).toEqual([
      "brain_create_project",
      "brain_get",
      "brain_get_graph",
      "brain_link",
      "brain_save",
      "brain_search",
      "brain_secret_list",
      "brain_secret_save",
      "brain_secret_write",
      "brain_unlink",
      "brain_update_status",
    ]);
    expect(estimateTokens(JSON.stringify(TOOL_DEFINITIONS))).toBeLessThanOrEqual(1400);
  });
});
