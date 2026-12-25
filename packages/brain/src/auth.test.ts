import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { OfflineError } from "./config.ts";
import {
  AUTH_EXIT_CODE,
  clearSession,
  configPath,
  getValidSession,
  loginWithPassword,
  NotLoggedInError,
  readConfig,
  readSession,
  refreshSession,
  sessionPath,
  writeSession,
  type Session,
} from "./auth.ts";
import { credentialsPath, KeychainError, type SecretStore, type SecretTokens } from "./secretStore.ts";
import { tempDir } from "./test/fakes.ts";

const nowSec = () => Math.floor(Date.now() / 1000);

function expiredSession(url = "https://cortex.test"): Session {
  return {
    url,
    anonKey: "anon",
    accessToken: "old-access",
    refreshToken: "refresh-1",
    expiresAt: nowSec() - 10,
    userId: "user-1",
    email: "me@example.com",
  };
}

/** GoTrue stand-in: rotates the refresh token and rejects any reuse, like the real thing. */
function mockGoTrue(delayMs = 30) {
  const calls: string[] = [];
  let current = "refresh-1";
  let generation = 1;
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push(String(input));
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    const { refresh_token: token } = JSON.parse(String(init?.body)) as { refresh_token: string };
    if (token !== current) return new Response('{"error":"refresh_token_already_used"}', { status: 400 });
    generation++;
    current = `refresh-${generation}`;
    return Response.json({
      access_token: `access-${generation}`,
      refresh_token: current,
      expires_in: 3600,
      user: { id: "user-1", email: "me@example.com" },
    });
  };
  return { calls, fetchImpl };
}

describe("session refresh", () => {
  it("lets exactly one of 10 concurrent callers spend the refresh token", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, expiredSession());
    const gotrue = mockGoTrue();

    const sessions = await Promise.all(
      Array.from({ length: 10 }, () => refreshSession({ dir, fetch: gotrue.fetchImpl })),
    );

    expect(gotrue.calls).toEqual(["https://cortex.test/auth/v1/token?grant_type=refresh_token"]);
    expect(new Set(sessions.map((s) => s.accessToken))).toEqual(new Set(["access-2"]));
    const onDisk = await readSession(dir);
    expect(onDisk?.refreshToken).toBe("refresh-2");
    expect(statSync(credentialsPath(dir)).mode & 0o777).toBe(0o600);
    expect(statSync(configPath(dir)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    // Atomic write leaves no temp file; the lock is released.
    expect(readdirSync(dir).sort()).toEqual([".credentials", "config.json"]);
  });

  it("does not refresh a session with more than 60s left", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, { ...expiredSession(), expiresAt: nowSec() + 600 });
    const gotrue = mockGoTrue();
    const session = await getValidSession({ dir, fetch: gotrue.fetchImpl });
    expect(session.accessToken).toBe("old-access");
    expect(gotrue.calls).toHaveLength(0);
  });

  it("refreshes inside the 60s margin", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, { ...expiredSession(), expiresAt: nowSec() + 30 });
    const gotrue = mockGoTrue(0);
    expect((await getValidSession({ dir, fetch: gotrue.fetchImpl })).accessToken).toBe("access-2");
  });

  it("recovers a lock older than 15s", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, expiredSession());
    writeFileSync(join(dir, "session.lock"), JSON.stringify({ pid: process.pid, ts: Date.now() - 20_000, token: "x" }));
    const gotrue = mockGoTrue(0);
    const started = Date.now();
    expect((await refreshSession({ dir, fetch: gotrue.fetchImpl })).accessToken).toBe("access-2");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(readdirSync(dir)).not.toContain("session.lock");
  });

  it("recovers a lock left by a dead process", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, expiredSession());
    writeFileSync(join(dir, "session.lock"), JSON.stringify({ pid: 2 ** 22 + 12345, ts: Date.now(), token: "x" }));
    const gotrue = mockGoTrue(0);
    expect((await refreshSession({ dir, fetch: gotrue.fetchImpl })).accessToken).toBe("access-2");
  });

  it("waits for a live lock holder, then uses its result", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, expiredSession());
    const lock = join(dir, "session.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: Date.now(), token: "other" }));
    const gotrue = mockGoTrue(0);
    const pending = refreshSession({ dir, fetch: gotrue.fetchImpl });
    await new Promise((resolve) => setTimeout(resolve, 150));
    // The "other process" refreshed while we waited, then released the lock.
    await writeSession(dir, { ...expiredSession(), accessToken: "theirs", expiresAt: nowSec() + 3600 });
    unlinkSync(lock);
    expect((await pending).accessToken).toBe("theirs");
    expect(gotrue.calls).toHaveLength(0);
  });

  it("keeps the session when GoTrue rejects the refresh", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, { ...expiredSession(), refreshToken: "revoked" });
    const gotrue = mockGoTrue(0);
    await expect(refreshSession({ dir, fetch: gotrue.fetchImpl })).rejects.toBeInstanceOf(NotLoggedInError);
    expect((await readSession(dir))?.refreshToken).toBe("revoked");
  });

  it.each([
    [400, '{"code":400,"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token: Refresh Token Not Found"}'],
    [400, '{"error":"invalid_grant","error_description":"Invalid Refresh Token"}'],
    [401, '{"error_code":"refresh_token_already_used"}'],
    [400, '{"error_code":"session_not_found"}'],
    [401, '{"error_code":"session_expired"}'],
  ])("treats %i %s as logged out", async (status, body) => {
    const dir = tempDir("auth");
    await writeSession(dir, expiredSession());
    const fetchImpl: typeof fetch = async () => new Response(body, { status });
    await expect(refreshSession({ dir, fetch: fetchImpl })).rejects.toBeInstanceOf(NotLoggedInError);
  });

  it.each([
    [429, '{"error_code":"over_request_rate_limit"}'],
    [408, ""],
    [500, '{"error":"invalid_grant"}'],
    [503, "unavailable"],
    [400, '{"error_code":"validation_failed"}'],
    [401, "not json"],
  ])("treats %i %s as transient and keeps the session", async (status, body) => {
    const dir = tempDir("auth");
    await writeSession(dir, expiredSession());
    const fetchImpl: typeof fetch = async () => new Response(body, { status });
    const error = await refreshSession({ dir, fetch: fetchImpl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OfflineError);
    expect(error).not.toBeInstanceOf(NotLoggedInError);
    expect((await readSession(dir))?.refreshToken).toBe("refresh-1");
  });

  it("makes the CLI exit with EX_CONFIG (78) when a login is needed", async () => {
    expect(AUTH_EXIT_CODE).toBe(78);
    const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
    const env = { PATH: process.env.PATH ?? "", CORTEX_CONFIG_DIR: tempDir("cfg"), CORTEX_MIRROR_DIR: tempDir("mirror"), CORTEX_SECRET_BACKEND: "file" };
    const error = await promisify(execFile)(process.execPath, [cli, "mirror", "--watch"], { env }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: AUTH_EXIT_CODE });
    expect(String((error as { stderr?: unknown }).stderr)).toContain("brain login");
  }, 20_000);

  it("is safe across separate processes", async () => {
    const calls: string[] = [];
    let current = "refresh-1";
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        calls.push(req.url ?? "");
        const token = (JSON.parse(body) as { refresh_token: string }).refresh_token;
        setTimeout(() => {
          if (token !== current) {
            res.writeHead(400).end('{"error":"reused"}');
            return;
          }
          current = "refresh-2";
          res.writeHead(200, { "Content-Type": "application/json" }).end(
            JSON.stringify({ access_token: "access-2", refresh_token: current, expires_in: 3600, user: { id: "user-1" } }),
          );
        }, 100);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const dir = tempDir("auth");
    await writeSession(dir, expiredSession(`http://127.0.0.1:${port}`));

    const authUrl = pathToFileURL(fileURLToPath(new URL("./auth.ts", import.meta.url))).href;
    const script = `import { refreshSession } from ${JSON.stringify(authUrl)};
      const s = await refreshSession({ dir: ${JSON.stringify(dir)} });
      process.stdout.write(s.accessToken);`;
    const run = promisify(execFile);
    try {
      const outputs = await Promise.all(
        Array.from({ length: 5 }, () => run(process.execPath, ["--input-type=module", "-e", script])),
      );
      expect(outputs.map((o) => o.stdout)).toEqual(Array(5).fill("access-2"));
      expect(calls).toHaveLength(1);
      expect(JSON.parse(readFileSync(credentialsPath(dir), "utf8")).refreshToken).toBe("refresh-2");
    } finally {
      server.close();
    }
  }, 20_000);
});

/** In-memory Keychain stand-in. */
class MemoryStore implements SecretStore {
  readonly backend = "keychain";
  items = new Map<string, SecretTokens>();
  writes = 0;
  failure: Error | null = null;

  private guard() {
    if (this.failure) throw this.failure;
  }
  async read(account: string) {
    this.guard();
    return this.items.get(account) ?? null;
  }
  async write(account: string, tokens: SecretTokens) {
    this.guard();
    this.writes++;
    this.items.set(account, tokens);
  }
  async delete(account: string) {
    this.guard();
    this.items.delete(account);
  }
}

describe("secret storage", () => {
  const expiresAt = nowSec() + 3600;
  const fresh = (url?: string): Session => ({ ...expiredSession(url), expiresAt });
  const filesIn = (dir: string) => readdirSync(dir).sort();

  it("keeps the tokens out of config.json", async () => {
    const dir = tempDir("auth");
    const secretStore = new MemoryStore();
    await writeSession(dir, fresh(), { secretStore });
    expect(filesIn(dir)).toEqual(["config.json"]);
    const config = readFileSync(configPath(dir), "utf8");
    expect(config).not.toContain("old-access");
    expect(config).not.toContain("refresh-1");
    expect(await readConfig(dir)).toMatchObject({ url: "https://cortex.test", storageBackend: "keychain" });
    expect(await readSession(dir, { secretStore })).toEqual(fresh());
  });

  it("migrates a legacy session.json exactly once across concurrent readers", async () => {
    const dir = tempDir("auth");
    const secretStore = new MemoryStore();
    writeFileSync(sessionPath(dir), JSON.stringify(fresh()), { mode: 0o644 });
    const sessions = await Promise.all(Array.from({ length: 8 }, () => readSession(dir, { secretStore })));
    expect(sessions).toEqual(Array(8).fill(fresh()));
    expect(secretStore.writes).toBe(1);
    expect(filesIn(dir)).toEqual(["config.json"]);
  });

  it("migrates and refreshes an expired legacy session through getValidSession", async () => {
    const dir = tempDir("auth");
    const secretStore = new MemoryStore();
    writeFileSync(sessionPath(dir), JSON.stringify(expiredSession()));
    const gotrue = mockGoTrue(0);
    expect((await getValidSession({ dir, fetch: gotrue.fetchImpl, secretStore })).accessToken).toBe("access-2");
    expect([...secretStore.items.values()]).toEqual([{ accessToken: "access-2", refreshToken: "refresh-2" }]);
    expect(filesIn(dir)).toEqual(["config.json"]);
  });

  it("keeps session.json when the migration cannot store the tokens", async () => {
    const dir = tempDir("auth");
    const secretStore = new MemoryStore();
    secretStore.failure = new Error("disk full");
    writeFileSync(sessionPath(dir), JSON.stringify(fresh()));
    await expect(readSession(dir, { secretStore })).rejects.toThrow("disk full");
    expect(filesIn(dir)).toEqual(["session.json"]);
  });

  it("does not create anything when there is no session", async () => {
    const dir = join(tempDir("auth"), "missing");
    expect(await readSession(dir)).toBeNull();
    expect(existsSync(dir)).toBe(false);
  });

  it("treats config without tokens, or corrupt files, as logged out without quoting them", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, fresh());
    writeFileSync(credentialsPath(dir), "not-json-secret");
    expect(await readSession(dir)).toBeNull();
    writeFileSync(sessionPath(dir), "legacy-not-json-secret");
    expect(await readSession(dir)).toBeNull();
  });

  it("reports a locked Keychain as offline, not as logged out", async () => {
    const dir = tempDir("auth");
    const secretStore = new MemoryStore();
    await writeSession(dir, fresh(), { secretStore });
    secretStore.failure = new KeychainError("read", "exit 36");
    const error = await getValidSession({ dir, secretStore }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OfflineError);
    expect(error).not.toBeInstanceOf(NotLoggedInError);
  });

  it("logs out of every place a session can be, and reports a Keychain that refuses", async () => {
    const dir = tempDir("auth");
    const secretStore = new MemoryStore();
    await writeSession(dir, fresh(), { secretStore });
    writeFileSync(sessionPath(dir), JSON.stringify(fresh()));
    await clearSession(dir, { secretStore });
    expect(filesIn(dir)).toEqual([]);
    expect(secretStore.items.size).toBe(0);
    expect(await readSession(dir, { secretStore })).toBeNull();

    await writeSession(dir, fresh(), { secretStore });
    secretStore.failure = new KeychainError("delete", "exit 36");
    await expect(clearSession(dir, { secretStore })).rejects.toBeInstanceOf(KeychainError);
    expect(filesIn(dir)).toEqual([]);
  });

  it("redacts tokens a server echoes in an error, before truncating it", async () => {
    const dir = tempDir("auth");
    await writeSession(dir, expiredSession());
    const secret = "s3cr3t-".repeat(60);
    const body = `{"error_code":"validation_failed","refresh_token":"${secret}"}`;
    const fetchImpl: typeof fetch = async () => new Response(body, { status: 400 });
    const refresh = await refreshSession({ dir, fetch: fetchImpl }).catch((e: unknown) => String(e));
    const login = await loginWithPassword({ url: "https://cortex.test", anonKey: "a" }, "me@example.com", "pw", {
      dir,
      fetch: fetchImpl,
    }).catch((e: unknown) => String(e));
    for (const message of [refresh, login]) {
      expect(message).toContain("[REDACTED]");
      expect(message).not.toContain("s3cr3t");
    }
  });

  it("whoami and status name the account and backend but never print a token; logout removes the session", async () => {
    const dir = tempDir("cfg");
    await writeSession(dir, fresh("http://127.0.0.1:9"));
    const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
    const env = { PATH: process.env.PATH ?? "", CORTEX_CONFIG_DIR: dir, CORTEX_MIRROR_DIR: tempDir("mirror"), CORTEX_SECRET_BACKEND: "file" };
    const run = (command: string) => promisify(execFile)(process.execPath, [cli, command], { env });
    const whoami = (await run("whoami")).stdout;
    expect(whoami).toContain("user: me@example.com (user-1)");
    expect(whoami).toContain("credentials: file (0600)");
    expect(whoami).toMatch(/token: valid (59|60) min/);
    const status = (await run("status")).stdout;
    expect(status).toContain("credentials: file (0600)");
    for (const output of [whoami, status]) expect(output).not.toMatch(/old-access|refresh-1/);
    await run("logout");
    expect(filesIn(dir)).toEqual([]);
    await expect(run("whoami")).rejects.toMatchObject({ code: AUTH_EXIT_CODE });
  }, 20_000);
});
