import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, link, mkdir, open, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { OfflineError } from "./config.ts";

export const SecretTokensSchema = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1) });
export type SecretTokens = z.infer<typeof SecretTokensSchema>;

export type SecretBackend = "keychain" | "file";

export interface SecretStore {
  /** Where the tokens live; for the Keychain-with-fallback store, where the last read or write went. */
  readonly backend: SecretBackend;
  read(account: string): Promise<SecretTokens | null>;
  write(account: string, tokens: SecretTokens): Promise<void>;
  delete(account: string): Promise<void>;
}

export const KEYCHAIN_SERVICE = "dev.inm1nd.cortex.brain";
export const credentialsPath = (dir: string) => join(dir, ".credentials");

/** Stable per config directory, so two `CORTEX_CONFIG_DIR`s never share a Keychain item. */
export function secretAccount(dir: string): string {
  return createHash("sha256").update(resolve(dir)).digest("hex");
}

/** Null when missing. A file another tool left group/world readable is tightened to 0600 first. */
export async function readPrivateFile(path: string): Promise<string | null> {
  try {
    if (((await stat(path)).mode & 0o077) !== 0) await chmod(path, 0o600);
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw error;
  }
}

/** Atomic replace, 0600 inside a 0700 directory: readers never see a half-written file. */
export async function writePrivateFile(path: string, text: string): Promise<void> {
  await mkdirPrivate(dirname(path));
  const tmp = `${path}.${process.pid}.tmp`;
  await unlink(tmp).catch(() => undefined);
  await writeFile(tmp, text, { mode: 0o600, flag: "wx" });
  await rename(tmp, path);
}

async function mkdirPrivate(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

/** Like `writePrivateFile`, in a directory that is not ours; fails with EEXIST unless `overwrite`. */
export async function placePrivateFile(path: string, data: string | Uint8Array, overwrite = false): Promise<void> {
  const tmp = join(dirname(path), `.cortex-${randomUUID()}.tmp`);
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      // drvfs and FAT ignore modes: do not leave a secret readable by everyone there.
      if (((await file.stat()).mode & 0o077) !== 0) throw new Error(`the filesystem of ${path} does not support private (0600) files`);
      await file.writeFile(data);
    } finally {
      await file.close();
    }
    // Neither follows a symlink at `path`; `link` also refuses to replace anything.
    await (overwrite ? rename(tmp, path) : link(tmp, path));
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Null for anything that is not a token pair; never throws, because JSON.parse errors quote their input. */
function parseTokens(text: string): SecretTokens | null {
  try {
    return SecretTokensSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/** `<config dir>/.credentials`; the directory already identifies the account. */
export class FileSecretStore implements SecretStore {
  readonly backend = "file";
  private readonly path: string;

  constructor(dir: string) {
    this.path = credentialsPath(dir);
  }

  async read(): Promise<SecretTokens | null> {
    const text = await readPrivateFile(this.path);
    return text === null ? null : parseTokens(text);
  }

  async write(_account: string, tokens: SecretTokens): Promise<void> {
    await writePrivateFile(this.path, `${JSON.stringify(tokens)}\n`);
  }

  async delete(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

export interface ExecResult {
  /** Exit code; -1 when the process timed out or could not start. */
  code: number;
  stdout: string;
}
export type ExecRunner = (args: readonly string[], stdin?: string) => Promise<ExecResult>;

const SECURITY = "/usr/bin/security";
/**
 * Kept short because reads and writes run under `session.lock`: read + 8 s refresh + write + read-back
 * must finish before STALE_LOCK_MS, or another process breaks the lock and reuses the refresh token.
 */
const SECURITY_TIMEOUT_MS = 2_000;
/** errSecItemNotFound, as `security` reports it. */
const ITEM_NOT_FOUND = 44;
/**
 * `security -i` reads 4096-byte lines and runs the overflow as a separate command: a longer line would
 * store a truncated secret and echo the rest to stderr.
 */
export const MAX_SECURITY_LINE_BYTES = 4_000;

const runSecurity: ExecRunner = (args, stdin) =>
  new Promise((done) => {
    const child = execFile(SECURITY, [...args], { timeout: SECURITY_TIMEOUT_MS, encoding: "utf8" }, (error, stdout) => {
      done({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout });
    });
    // The process may exit before reading its input.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(stdin ?? "");
  });

/** Never carries `security` output: it can contain the secret in a form redaction does not recognise. */
export class KeychainError extends OfflineError {
  constructor(action: string, detail: string, command = "login") {
    super(`macOS Keychain ${action} failed (${detail}); unlock it, or set CORTEX_SECRET_BACKEND=file and run \`brain ${command}\``);
    this.name = "KeychainError";
  }
}

/** Tokens as base64url JSON in a generic password. The secret travels over stdin, never in argv. */
export class MacKeychainStore implements SecretStore {
  readonly backend = "keychain";
  private readonly run: ExecRunner;

  constructor(run: ExecRunner = runSecurity) {
    this.run = run;
  }

  async read(account: string): Promise<SecretTokens | null> {
    const { code, stdout } = await this.run(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"]);
    if (code === ITEM_NOT_FOUND) return null;
    if (code !== 0) throw new KeychainError("read", `exit ${code}`);
    return parseTokens(Buffer.from(stdout.trim(), "base64url").toString("utf8"));
  }

  async write(account: string, tokens: SecretTokens): Promise<void> {
    const secret = Buffer.from(JSON.stringify(tokens)).toString("base64url");
    const line = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${account} -w ${secret}\n`;
    if (Buffer.byteLength(line) > MAX_SECURITY_LINE_BYTES) throw new KeychainError("write", "tokens too long");
    const { code } = await this.run(["-i"], line);
    if (code !== 0) throw new KeychainError("write", `exit ${code}`);
    const saved = await this.read(account);
    if (saved?.accessToken !== tokens.accessToken || saved.refreshToken !== tokens.refreshToken) {
      throw new KeychainError("write", "read-back mismatch");
    }
  }

  async delete(account: string): Promise<void> {
    const { code } = await this.run(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account]);
    if (code !== 0 && code !== ITEM_NOT_FOUND) throw new KeychainError("delete", `exit ${code}`);
  }
}

/**
 * Keychain first, `.credentials` when the Keychain refuses a write (locked, headless). The file exists
 * only while it holds the newest tokens, so reads check it first: an older refresh token left in the
 * Keychain is already spent, and reusing it would revoke the whole session.
 */
export class FallbackSecretStore implements SecretStore {
  backend: SecretBackend = "keychain";
  private readonly keychain: SecretStore;
  private readonly file: SecretStore;

  constructor(keychain: SecretStore, file: SecretStore) {
    this.keychain = keychain;
    this.file = file;
  }

  async read(account: string): Promise<SecretTokens | null> {
    const fromFile = await this.file.read(account);
    this.backend = fromFile ? "file" : "keychain";
    return fromFile ?? this.keychain.read(account);
  }

  async write(account: string, tokens: SecretTokens): Promise<void> {
    try {
      await this.keychain.write(account, tokens);
    } catch {
      await this.file.write(account, tokens);
      this.backend = "file";
      return;
    }
    await this.file.delete(account);
    this.backend = "keychain";
  }

  async delete(account: string): Promise<void> {
    await this.file.delete(account);
    await this.keychain.delete(account);
  }
}

export function createSecretStore(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): SecretStore {
  const file = new FileSecretStore(dir);
  if (platform !== "darwin" || env.CORTEX_SECRET_BACKEND === "file") return file;
  return new FallbackSecretStore(new MacKeychainStore(), file);
}

export const backendLabel = (backend: SecretBackend) => (backend === "keychain" ? "macOS Keychain" : "file (0600)");

// ---------------------------------------------------------------------------
// Vault key (Cortex Secrets): apart from the session tokens, so `brain logout` leaves it alone
// ---------------------------------------------------------------------------

export const VAULT_KEYCHAIN_SERVICE = "dev.inm1nd.cortex.vault";

/** This device's copy of one account's vault key. There is no overwrite: losing the only copy loses the secrets. */
export interface VaultKeyStore {
  /** Where the key is, for messages. */
  readonly location: string;
  read(): Promise<Uint8Array | null>;
  /** Fails when any key is already stored. */
  create(key: Uint8Array): Promise<void>;
  /** Only for undoing a `create`. */
  delete(): Promise<void>;
}

export class FileVaultKeyStore implements VaultKeyStore {
  readonly location: string;

  constructor(dir: string, userId: string) {
    this.location = join(dir, `.vault-key-${vaultAccount(dir, userId).slice(0, 16)}`);
  }

  async read(): Promise<Uint8Array | null> {
    const text = await readPrivateFile(this.location);
    return text === null ? null : Buffer.from(text.trim(), "hex");
  }

  async create(key: Uint8Array): Promise<void> {
    await mkdirPrivate(dirname(this.location));
    await placePrivateFile(this.location, `${Buffer.from(key).toString("hex")}\n`);
  }

  async delete(): Promise<void> {
    await rm(this.location, { force: true });
  }
}

/** No file fallback, unlike the tokens: a long-lived key must not end up in a file without the user's say. */
export class KeychainVaultKeyStore implements VaultKeyStore {
  readonly location: string;
  private readonly account: string;
  private readonly run: ExecRunner;

  constructor(dir: string, userId: string, run: ExecRunner = runSecurity) {
    this.account = vaultAccount(dir, userId);
    this.location = `macOS Keychain, service ${VAULT_KEYCHAIN_SERVICE}, account ${this.account}`;
    this.run = run;
  }

  async read(): Promise<Uint8Array | null> {
    const { code, stdout } = await this.run(["find-generic-password", "-s", VAULT_KEYCHAIN_SERVICE, "-a", this.account, "-w"]);
    if (code === ITEM_NOT_FOUND) return null;
    if (code !== 0) throw new KeychainError("read", `exit ${code}`, "secret unlock");
    return Buffer.from(stdout.trim(), "hex");
  }

  async create(key: Uint8Array): Promise<void> {
    // Without -U, `security` refuses to replace an existing item.
    const secret = Buffer.from(key).toString("hex");
    const { code } = await this.run(["-i"], `add-generic-password -s ${VAULT_KEYCHAIN_SERVICE} -a ${this.account} -w ${secret}\n`);
    // `security -i` can report success for a failed command, so the read-back decides.
    if (code !== 0 || !Buffer.from(key).equals((await this.read()) ?? Buffer.alloc(0))) {
      throw new KeychainError("write", code === 0 ? "read-back mismatch" : `exit ${code}`, "secret unlock");
    }
  }

  async delete(): Promise<void> {
    const { code } = await this.run(["delete-generic-password", "-s", VAULT_KEYCHAIN_SERVICE, "-a", this.account]);
    if (code !== 0 && code !== ITEM_NOT_FOUND) throw new KeychainError("delete", `exit ${code}`, "secret unlock");
  }
}

/** Per config directory and user: another account on this device gets its own key. */
const vaultAccount = (dir: string, userId: string) => createHash("sha256").update(`${resolve(dir)}\0${userId}`).digest("hex");

export function createVaultKeyStore(
  dir: string,
  userId: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): VaultKeyStore {
  if (platform !== "darwin" || env.CORTEX_SECRET_BACKEND === "file") return new FileVaultKeyStore(dir, userId);
  return new KeychainVaultKeyStore(dir, userId);
}
