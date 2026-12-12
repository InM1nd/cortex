import { randomUUID } from "node:crypto";
import { chmod, link, mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { validateServerUrl, type Database } from "@cortex/core";
import { z } from "zod";
import { configDir, fetchOnline, NETWORK_TIMEOUT_MS, OfflineError } from "./config.ts";

export type CortexClient = SupabaseClient<Database>;

export const SessionSchema = z.object({
  // A tampered session must not send tokens over cleartext or to a javascript:/file: URL.
  url: z.string().refine((url) => validateServerUrl(url).ok, "server URL must be https:// (http:// only for localhost)"),
  anonKey: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  /** Unix seconds, as GoTrue reports `expires_at`. */
  expiresAt: z.number(),
  userId: z.string().min(1),
  email: z.string().nullable(),
});
export type Session = z.infer<typeof SessionSchema>;

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().optional(),
  expires_at: z.number().optional(),
  user: z.object({ id: z.string().min(1), email: z.string().nullish() }),
});

/** Refresh when the access token has less than this left. */
export const REFRESH_MARGIN_MS = 60_000;
export const STALE_LOCK_MS = 15_000;
const LOCK_TIMEOUT_MS = 30_000;

export interface AuthOptions {
  dir?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/** `EX_CONFIG`: the CLI exits with it when login is needed, so supervisors stop restarting it. */
export const AUTH_EXIT_CODE = 78;

export class NotLoggedInError extends Error {
  constructor(message = "not logged in: run `brain login`") {
    super(message);
    this.name = "NotLoggedInError";
  }
}

export const sessionPath = (dir: string) => join(dir, "session.json");
const lockPath = (dir: string) => join(dir, "session.lock");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function readSession(dir = configDir()): Promise<Session | null> {
  let text: string;
  try {
    text = await readFile(sessionPath(dir), "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return null;
    throw error;
  }
  // Tokens are bearer credentials: tighten a session file another tool left group/world readable.
  const info = await stat(sessionPath(dir));
  if ((info.mode & 0o077) !== 0) await chmod(sessionPath(dir), 0o600);
  const parsed = SessionSchema.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : null;
}

/** Atomic replace: readers never see a half-written file. Callers hold the session lock. */
export async function writeSession(dir: string, session: Session): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const tmp = `${sessionPath(dir)}.${process.pid}.tmp`;
  await unlink(tmp).catch(() => undefined);
  await writeFile(tmp, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await rename(tmp, sessionPath(dir));
}

interface LockInfo {
  pid: number;
  ts: number;
  token: string;
}

async function readLock(path: string): Promise<LockInfo | null> {
  try {
    const text = await readFile(path, "utf8");
    try {
      const value = JSON.parse(text) as Partial<LockInfo>;
      if (typeof value.pid === "number" && typeof value.ts === "number" && typeof value.token === "string") {
        return { pid: value.pid, ts: value.ts, token: value.token };
      }
    } catch {
      // Created but not written yet: judge it by mtime alone.
    }
    return { pid: 0, ts: (await stat(path)).mtimeMs, token: "" };
  } catch (error) {
    if (isCode(error, "ENOENT")) return null;
    throw error;
  }
}

function pidAlive(pid: number): boolean {
  if (pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isCode(error, "EPERM");
  }
}

function isStale(info: LockInfo, staleMs: number): boolean {
  return Date.now() - info.ts > staleMs || !pidAlive(info.pid);
}

/**
 * Removes a stale lock. The lock is renamed aside first and re-checked, so two processes that both
 * judged it stale cannot delete each other's fresh lock. True means "retry acquiring now".
 */
async function breakStaleLock(path: string, staleMs: number): Promise<boolean> {
  const info = await readLock(path);
  if (!info) return true;
  if (!isStale(info, staleMs)) return false;
  const aside = `${path}.${process.pid}.${randomUUID()}.stale`;
  try {
    await rename(path, aside);
  } catch {
    return true;
  }
  const moved = await readLock(aside);
  if (moved && !isStale(moved, staleMs)) {
    // Took a lock acquired after our check: put it back unless the slot is taken again.
    await link(aside, path).catch(() => undefined);
  }
  await unlink(aside).catch(() => undefined);
  return true;
}

/** Cross-process mutex on `session.lock` (`O_CREAT|O_EXCL`), with stale-lock recovery. */
export async function withSessionLock<T>(
  dir: string,
  fn: () => Promise<T>,
  staleMs = STALE_LOCK_MS,
): Promise<T> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = lockPath(dir);
  const token = randomUUID();
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, ts: Date.now(), token }));
      } finally {
        await handle.close();
      }
      break;
    } catch (error) {
      if (!isCode(error, "EEXIST")) throw error;
    }
    if (await breakStaleLock(path, staleMs)) continue;
    if (Date.now() - started > LOCK_TIMEOUT_MS) throw new Error(`timed out waiting for ${path}`);
    await sleep(Math.min(500, 10 * 2 ** attempt) + Math.random() * 10);
  }
  try {
    return await fn();
  } finally {
    const held = await readLock(path).catch(() => null);
    if (held?.token === token) await unlink(path).catch(() => undefined);
  }
}

function sessionFromTokens(url: string, anonKey: string, body: unknown, nowMs: number): Session {
  const token = TokenResponseSchema.parse(body);
  const expiresAt = token.expires_at ?? Math.floor(nowMs / 1000) + (token.expires_in ?? 3600);
  return {
    url,
    anonKey,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt,
    userId: token.user.id,
    email: token.user.email ?? null,
  };
}

/** GoTrue errors after which the refresh token can never work again. */
const TERMINAL_REFRESH_ERRORS = new Set(["refresh_token_not_found", "refresh_token_already_used", "invalid_grant", "session_not_found", "session_expired"]);

function isTerminalRefreshError(status: number, body: string): boolean {
  if (status !== 400 && status !== 401) return false;
  try {
    const parsed = JSON.parse(body) as { error_code?: unknown; error?: unknown };
    return [parsed.error_code, parsed.error].some((code) => typeof code === "string" && TERMINAL_REFRESH_ERRORS.has(code));
  } catch {
    return false;
  }
}

const isFresh = (session: Session, nowMs: number) => session.expiresAt * 1000 - nowMs > REFRESH_MARGIN_MS;

/**
 * GoTrue rotates refresh tokens and revokes the whole family when one is reused, so only one
 * process may refresh: take the lock, re-read the file (another process may have refreshed while
 * we waited), and only then spend the refresh token.
 */
export async function refreshSession(options: AuthOptions = {}): Promise<Session> {
  const dir = options.dir ?? configDir();
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetch ?? fetch;
  return withSessionLock(dir, async () => {
    const current = await readSession(dir);
    if (!current) throw new NotLoggedInError();
    if (isFresh(current, now())) return current;
    const response = await fetchOnline(fetchImpl, `${current.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: current.anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: current.refreshToken }),
    });
    if (!response.ok) {
      const body = await response.text();
      const message = `session refresh failed (${response.status} ${body.slice(0, 200)})`;
      if (isTerminalRefreshError(response.status, body)) throw new NotLoggedInError(`${message}: run \`brain login\``);
      // Rate limits, timeouts and server errors pass; the session stays and the next call retries.
      throw new OfflineError(message);
    }
    const next = sessionFromTokens(current.url, current.anonKey, await response.json(), now());
    await writeSession(dir, next);
    return next;
  });
}

export async function getValidSession(options: AuthOptions = {}): Promise<Session> {
  const session = await readSession(options.dir ?? configDir());
  if (!session) throw new NotLoggedInError();
  return isFresh(session, (options.now ?? Date.now)()) ? session : refreshSession(options);
}

/**
 * Auth is fully manual: no client ever spends a refresh token on its own. Requests time out, so a
 * sleeping server surfaces as an offline error instead of a hang.
 */
export function createCortexClient(
  session: Pick<Session, "url" | "anonKey" | "accessToken">,
  timeoutMs = NETWORK_TIMEOUT_MS,
): CortexClient {
  const timedFetch: typeof fetch = (input, init) =>
    fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
  const client = createClient<Database>(session.url, session.anonKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${session.accessToken}` }, fetch: timedFetch },
  });
  client.realtime.setAuth(session.accessToken);
  return client;
}

export interface Connection {
  session: Session;
  client: CortexClient;
}

/** For long-running processes: a fresh session on every call, a new client only when the token rotates. */
export function createConnectionProvider(
  options: AuthOptions & { timeoutMs?: number } = {},
): () => Promise<Connection> {
  let cached: Connection | null = null;
  return async () => {
    const session = await getValidSession(options);
    if (cached?.session.accessToken !== session.accessToken) {
      cached = { session, client: createCortexClient(session, options.timeoutMs) };
    }
    return cached;
  };
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

export interface LoginTarget {
  url: string;
  anonKey: string;
}

async function gotrue(target: LoginTarget, path: string, body: unknown, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchOnline(fetchImpl, `${target.url}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: target.anonKey, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`login failed (${response.status}): ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

async function saveLogin(target: LoginTarget, body: unknown, options: AuthOptions): Promise<Session> {
  const dir = options.dir ?? configDir();
  const session = sessionFromTokens(target.url, target.anonKey, body, (options.now ?? Date.now)());
  await withSessionLock(dir, () => writeSession(dir, session));
  return session;
}

export async function loginWithPassword(
  target: LoginTarget,
  email: string,
  password: string,
  options: AuthOptions = {},
): Promise<Session> {
  const body = await gotrue(target, "token?grant_type=password", { email, password }, options.fetch ?? fetch);
  return saveLogin(target, body, options);
}

export async function sendOtp(target: LoginTarget, email: string, options: AuthOptions = {}): Promise<void> {
  await gotrue(target, "otp", { email, create_user: false }, options.fetch ?? fetch);
}

export async function verifyOtp(
  target: LoginTarget,
  email: string,
  code: string,
  options: AuthOptions = {},
): Promise<Session> {
  const body = await gotrue(target, "verify", { type: "email", email, token: code }, options.fetch ?? fetch);
  return saveLogin(target, body, options);
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;
}
