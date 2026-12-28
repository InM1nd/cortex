import { spawnSync } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { MAX_SECRET_BYTES, type SecretKind } from "@cortex/core";
import { placePrivateFile } from "./secretStore.ts";
import { openSecret, SecretError, type SecretContext } from "./secrets.ts";
import type { SecretMeta } from "./store.ts";

export interface SecretFile {
  path: string;
  filename: string;
  kind: SecretKind;
  data: Buffer;
}

/** Reads a regular file of 1 byte–64 KB. With `root`, only one that is inside it once symlinks are resolved. */
export async function readSecretFile(cwd: string, path: string, root?: string): Promise<SecretFile> {
  if (path.includes("\0")) throw new SecretError("the file path contains a NUL byte");
  const real = await realpath(resolve(cwd, path)).catch(() => null);
  if (!real) throw new SecretError(`file not found: ${resolve(cwd, path)}`);
  if (root !== undefined) {
    const inside = relative(await realpath(root), real);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
      throw new SecretError("the file is outside the working directory: ask the user to run `brain secret set <name> --file <path>`");
    }
  }
  // NONBLOCK: opening a FIFO must not hang. The checks use the open file, so it cannot be swapped after them.
  const file = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new SecretError(`not a regular file: ${real}`);
    if (info.size > MAX_SECRET_BYTES) throw new SecretError(`larger than ${MAX_SECRET_BYTES / 1024} KB: ${real}`);
    const data = await file.readFile();
    const filename = basename(path);
    return { path: real, filename, kind: /^\.env(?:\.|$)|\.env$/i.test(filename) ? "env" : "file", data };
  } finally {
    await file.close();
  }
}

/** git without inherited GIT_DIR and friends, which could point it at another repository. */
function gitStatus(args: readonly string[], cwd: string): number | null {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return spawnSync("git", args, { cwd, env, stdio: "ignore" }).status;
}

function insideRepository(dir: string): boolean {
  // Looked up by hand as well: git also fails for reasons other than "not a repository".
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return true;
    if (dirname(at) === at) return gitStatus(["rev-parse", "--git-dir"], dir) === 0;
  }
}

/** Resolves where a secret may be written, or throws: no symlink, no accidental overwrite, nothing git could commit. */
async function checkTarget(cwd: string, path: string, overwrite: boolean): Promise<string> {
  if (path.includes("\0")) throw new SecretError("the path contains a NUL byte");
  const wanted = resolve(cwd, path);
  // The real directory, so a symlinked one cannot lead into a repository unnoticed.
  const dir = await realpath(dirname(wanted)).catch(() => null);
  if (!dir) throw new SecretError(`directory not found: ${dirname(wanted)}`);
  const target = join(dir, basename(wanted));
  const info = await lstat(target).catch(() => null);
  if (info?.isSymbolicLink()) throw new SecretError(`refusing to write through a symlink: ${target}`);
  if (info && !info.isFile()) throw new SecretError(`not a regular file: ${target}`);
  if (info && !overwrite) throw new SecretError(`file exists: ${target}. Pass --force (MCP: overwrite) to replace it`);
  if (insideRepository(dir)) {
    const file = `./${basename(target)}`;
    if (gitStatus(["--literal-pathspecs", "ls-files", "--error-unmatch", "--", file], dir) === 0) {
      throw new SecretError(`refusing to write a secret to a file tracked by git: ${target}`);
    }
    if (gitStatus(["check-ignore", "-q", "--", file], dir) !== 0) {
      throw new SecretError(`refusing to write a secret where git would pick it up: add ${target} to .gitignore first`);
    }
  }
  return target;
}

/** Decrypts a secret into a 0600 file. */
export async function writeSecret(
  ctx: SecretContext,
  name: string,
  target: { cwd: string; path: string; overwrite: boolean },
): Promise<{ path: string; meta: SecretMeta }> {
  const path = await checkTarget(target.cwd, target.path, target.overwrite);
  const { meta, data } = await openSecret(ctx, name, "write");
  try {
    await placePrivateFile(path, data, target.overwrite);
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") throw new SecretError(`file exists: ${path}`);
    throw error;
  }
  return { path, meta };
}
