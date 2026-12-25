import { randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { validateServerUrl, type Database } from "@cortex/core";
import { z } from "zod";
import { configDir, fetchOnline, NETWORK_TIMEOUT_MS, OfflineError, redactSecrets } from "./config.ts";
import {
  createSecretStore,
  readPrivateFile,
  secretAccount,
  SecretTokensSchema,
  writePrivateFile,
  type SecretStore,
} from "./secretStore.ts";

export type CortexClient = SupabaseClient<Database>;

/** Non-secret half of a session, stored in `config.json`. */
export const ConfigSchema = z.object({
  // A tampered config must not send tokens over cleartext or to a javascript:/file: URL.
  url: z.string().refine((url) => validateServerUrl(url).ok, "server URL must be https:// (http:// only for localhost)"),
  anonKey: z.string().min(1),
  /** Unix seconds, as GoTrue reports `expires_at`. */
  expiresAt: z.number(),
  userId: z.string().min(1),
  email: z.string().nullable(),
  /** Where the last write put the tokens; informational, reads ask the `SecretStore`. */
  storageBackend: z.enum(["keychain", "file"]),
});
export type StoredConfig = z.infer<typeof ConfigSchema>;

/** A whole session; also the format of the pre-Keychain `session.json`. */
export const SessionSchema = ConfigSchema.omit({ storageBackend: true }).extend(SecretTokensSchema.shape);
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
  /** Defaults to the macOS Keychain on darwin and `.credentials` elsewhere. */
  secretStore?: SecretStore;
}

/** `EX_CONFIG`: the CLI exits with it when login is needed, so supervisors stop restarting it. */
export const AUTH_EXIT_CODE = 78;

export class NotLoggedInError extends Error {
  constructor(message = "not logged in: run `brain login`") {
    super(message);
    this.name = "NotLoggedInError";
  }
}

export const configPath = (dir: string) => join(dir, "config.json");
/** Legacy file that held the tokens in plain text; migrated and removed on first read. */
export const sessionPath = (dir: string) => join(dir, "session.json");
const lockPath = (dir: string) => join(dir, "session.lock");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type StoreOptions = Pick<AuthOptions, "secretStore">;
const storeFor = (dir: string, options: StoreOptions) => options.secretStore ?? createSecretStore(dir);

/** Null when missing or invalid; never throws a JSON.parse error, which would quote the file. */
async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const text = await readPrivateFile(path);
  try {
    return text === null ? null : (schema.safeParse(JSON.parse(text)).data ?? null);
  } catch {
    return null;
  }
}

/** The non-secret half only: no Keychain access, no tokens in memory. */
export function readConfig(dir = configDir()): Promise<StoredConfig | null> {
  return readJson(configPath(dir), ConfigSchema);
}

/**
 * Lock-free read. Writers store the tokens before the config and this reads the config first, so a
 * config never pairs with older tokens; the second config read catches a login that replaced both.
 */
async function readStored(dir: string, store: SecretStore): Promise<Session | null> {
  const config = await readConfig(dir);
  if (!config) return null;
  const tokens = await store.read(secretAccount(dir));
  if (!tokens || JSON.stringify(await readConfig(dir)) !== JSON.stringify(config)) return null;
  const { storageBackend: _, ...rest } = config;
  return { ...rest, ...tokens };
}

/** Callers hold the session lock, which is not reentrant. Moves a legacy `session.json` over. */
async function readSessionLocked(dir: string, store: SecretStore): Promise<Session | null> {
  const stored = await readStored(dir, store);
  if (stored) return stored;
  const legacy = await readJson(sessionPath(dir), SessionSchema);
  if (legacy) await writeSession(dir, legacy, { secretStore: store });
  return legacy;
}

const exists = (path: string) => stat(path).then(() => true, () => false);

export async function readSession(dir = configDir(), options: StoreOptions = {}): Promise<Session | null> {
  const store = storeFor(dir, options);
  const stored = await readStored(dir, store);
  if (stored) return stored;
  // Never logged in: do not create the directory or a lock just to find that out.
  const present = await Promise.all([configPath(dir), sessionPath(dir), lockPath(dir)].map(exists));
  if (!present.includes(true)) return null;
  // A legacy file to migrate, or a login in progress: settle it under the lock.
  return withSessionLock(dir, () => readSessionLocked(dir, store));
}

/** Callers hold the session lock. Tokens go first, see `readStored`. */
export async function writeSession(dir: string, session: Session, options: StoreOptions = {}): Promise<void> {
  const store = storeFor(dir, options);
  const { accessToken, refreshToken, ...rest } = session;
  const previous = await readConfig(dir);
  if (previous && (previous.url !== rest.url || previous.userId !== rest.userId)) {
    // Another account: no reader may pair the old server with the new tokens.
    await rm(configPath(dir), { force: true });
  }
  await store.write(secretAccount(dir), { accessToken, refreshToken });
  const config: StoredConfig = { ...rest, storageBackend: store.backend };
  await writePrivateFile(configPath(dir), `${JSON.stringify(config, null, 2)}\n`);
  await rm(sessionPath(dir), { force: true });
}

/** Logs this machine out: tokens from every backend, `config.json` and a leftover `session.json`. */
export async function clearSession(dir = configDir(), options: StoreOptions = {}): Promise<void> {
  const store = storeFor(dir, options);
  await withSessionLock(dir, async () => {
    // Files go first, so a Keychain failure still logs out, and is then reported.
    await rm(configPath(dir), { force: true });
    await rm(sessionPath(dir), { force: true });
    await store.delete(secretAccount(dir));
  });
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
 * process may refresh: take the lock, re-read the session (another process may have refreshed while
 * we waited), and only then spend the refresh token.
 */
export async function refreshSession(options: AuthOptions = {}): Promise<Session> {
  const dir = options.dir ?? configDir();
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetch ?? fetch;
  const store = storeFor(dir, options);
  return withSessionLock(dir, async () => {
    const current = await readSessionLocked(dir, store);
    if (!current) throw new NotLoggedInError();
    if (isFresh(current, now())) return current;
    const response = await fetchOnline(fetchImpl, `${current.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: current.anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: current.refreshToken }),
    });
    if (!response.ok) {
      const body = await response.text();
      const message = `session refresh failed (${response.status} ${redactSecrets(body).slice(0, 200)})`;
      if (isTerminalRefreshError(response.status, body)) throw new NotLoggedInError(`${message}: run \`brain login\``);
      // Rate limits, timeouts and server errors pass; the session stays and the next call retries.
      throw new OfflineError(message);
    }
    const next = sessionFromTokens(current.url, current.anonKey, await response.json(), now());
    await writeSession(dir, next, { secretStore: store });
    return next;
  });
}

export async function getValidSession(options: AuthOptions = {}): Promise<Session> {
  const session = await readSession(options.dir ?? configDir(), options);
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
  if (!response.ok) throw new Error(`login failed (${response.status}): ${redactSecrets(text).slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

async function saveLogin(target: LoginTarget, body: unknown, options: AuthOptions): Promise<Session> {
  const dir = options.dir ?? configDir();
  const session = sessionFromTokens(target.url, target.anonKey, body, (options.now ?? Date.now)());
  await withSessionLock(dir, () => writeSession(dir, session, options));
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
