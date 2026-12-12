import { execFile } from "node:child_process";
import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { OfflineError } from "./config.ts";
import {
  AUTH_EXIT_CODE,
  getValidSession,
  NotLoggedInError,
  readSession,
  refreshSession,
  sessionPath,
  writeSession,
  type Session,
} from "./auth.ts";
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
    expect(statSync(sessionPath(dir)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    // Atomic write leaves no temp file; the lock is released.
    expect(readdirSync(dir).sort()).toEqual(["session.json"]);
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
    const env = { PATH: process.env.PATH ?? "", CORTEX_CONFIG_DIR: tempDir("cfg"), CORTEX_MIRROR_DIR: tempDir("mirror") };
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
      expect(JSON.parse(readFileSync(sessionPath(dir), "utf8")).refreshToken).toBe("refresh-2");
    } finally {
      server.close();
    }
  }, 20_000);
});
