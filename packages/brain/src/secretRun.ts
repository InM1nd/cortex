import { spawn } from "node:child_process";
import { constants } from "node:os";
import { Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { SecretError, secretEnvVars } from "@cortex/core";
import { openSecret, type SecretContext } from "./secrets.ts";

const MASK = Buffer.from("***");
/** Shorter values of an env file (`1`, `dev`) are not masked: they would blot out ordinary output. */
const MIN_MASKED_BYTES = 4;

/**
 * Replaces every occurrence of `values` in a byte stream, also when split across chunks. Holds back only a
 * tail that could be the start of a value, so prompts and progress output still appear at once.
 */
export function createMasker(values: readonly string[]): Transform {
  // Tools print multi-line values with other line endings or indentation: mask their lines as well.
  const needles = [...new Set(values.flatMap((v) => [v, ...v.split(/\r?\n/).filter((line) => line !== v && line.trim().length >= 8)]))]
    .filter(Boolean)
    .map((value) => Buffer.from(value));
  let pending = Buffer.alloc(0);
  /** Leading bytes of `pending` that belong to a value already found. */
  let covered = 0;

  const process = (chunk: Buffer, last: boolean): Buffer => {
    const text = Buffer.concat([pending, chunk]);
    let hold = text.length;
    const found: [start: number, end: number][] = covered > 0 ? [[0, covered]] : [];
    for (const needle of needles) {
      for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) found.push([at, at + needle.length]);
      if (last) continue;
      const first = needle.subarray(0, 1);
      for (let at = text.indexOf(first, Math.max(0, text.length - needle.length + 1)); at >= 0 && at < hold; at = text.indexOf(first, at + 1)) {
        if (needle.subarray(0, text.length - at).equals(text.subarray(at))) hold = at;
      }
    }
    found.sort((a, b) => a[0] - b[0]);
    const out: Buffer[] = [];
    let done = 0;
    let maskedTo = 0;
    for (const [start, end] of found) {
      if (start >= hold) break;
      if (start >= maskedTo) out.push(text.subarray(done, start), MASK);
      maskedTo = Math.max(maskedTo, end);
      done = Math.min(maskedTo, hold);
    }
    out.push(text.subarray(done, hold));
    pending = text.subarray(hold);
    covered = Math.max(0, maskedTo - hold);
    return Buffer.concat(out);
  };

  return new Transform({
    transform: (chunk: Buffer, _encoding, done) => done(null, process(chunk, false)),
    flush: (done) => done(null, process(Buffer.alloc(0), true)),
  });
}

export interface InjectedSecrets {
  env: Record<string, string>;
  /** What the masker looks for. */
  values: string[];
}

/** `specs`: names of env secrets, or `VAR=name` for value secrets. */
export async function collectEnv(ctx: SecretContext, specs: readonly string[]): Promise<InjectedSecrets> {
  const env = new Map<string, string>();
  const from = new Map<string, string>();
  const values: string[] = [];
  const add = (variable: string, value: string, name: string) => {
    if (env.has(variable)) throw new SecretError(`${variable} is set by both "${from.get(variable)}" and "${name}"`);
    if (value.includes("\0")) throw new SecretError(`"${name}" holds binary data, which cannot be a variable: use \`brain secret write\``);
    env.set(variable, value);
    from.set(variable, name);
  };
  for (const spec of specs) {
    const split = spec.indexOf("=");
    const variable = split < 0 ? null : spec.slice(0, split);
    const name = spec.slice(split + 1);
    if (variable !== null && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) throw new SecretError("usage: VAR=<secret name>");
    const { data } = await openSecret(ctx, name, "run", ({ kind }) => {
      if (kind === "file") throw new SecretError(`"${name}" is a file: use \`brain secret write ${name} --to <path>\``);
      if (kind === "value" && variable === null) throw new SecretError(`"${name}" is a single value: name its variable, VAR=${name}`);
      if (kind === "env" && variable !== null) throw new SecretError(`"${name}" is an env file with its own variable names: pass just ${name}`);
    });
    if (variable === null) {
      for (const [key, value] of secretEnvVars(data)) {
        add(key, value, name);
        if (Buffer.byteLength(value) >= MIN_MASKED_BYTES) values.push(value);
      }
    } else {
      // Bytes that are not UTF-8 would reach the child changed.
      const value = Buffer.from(data).toString("utf8");
      if (!Buffer.from(value).equals(data)) throw new SecretError(`"${name}" holds binary data, which cannot be a variable: use \`brain secret write\``);
      add(variable, value, name);
      values.push(value);
    }
  }
  return { env: Object.fromEntries(env), values };
}

export interface RunStreams {
  stdout: Writable & { isTTY?: boolean };
  stderr: Writable & { isTTY?: boolean };
}

const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

/**
 * Runs `command` without a shell, with the secrets in its environment only. Output is masked wherever it does
 * not go straight to a person's terminal. Resolves to the exit code, or the signal that ended the child.
 */
export async function runWithSecrets(
  command: readonly string[],
  { env, values }: InjectedSecrets,
  interactive: boolean,
  streams: RunStreams = process,
): Promise<number | NodeJS.Signals> {
  const [file = "", ...args] = command;
  const direct = (stream: RunStreams["stdout"]) => interactive && stream.isTTY === true;
  const child = spawn(file, args, {
    env: { ...process.env, ...env },
    stdio: ["inherit", direct(streams.stdout) ? "inherit" : "pipe", direct(streams.stderr) ? "inherit" : "pipe"],
  });
  const forward = (signal: NodeJS.Signals) => {
    // Ctrl-C and Ctrl-\ reach the child from the terminal already.
    if (process.stdin.isTTY && (signal === "SIGINT" || signal === "SIGQUIT")) return;
    child.kill(signal);
  };
  for (const signal of FORWARDED) process.on(signal, forward);
  const copy = (from: NodeJS.ReadableStream | null, to: Writable) =>
    // A reader that went away (`| head`) ends the copy, and the child gets EPIPE as it would without us.
    from ? pipeline(from, createMasker(values), to, { end: false }).catch(() => undefined) : Promise.resolve();
  try {
    const [result] = await Promise.all([
      new Promise<number | NodeJS.Signals>((done, reject) => {
        child.on("error", (error: NodeJS.ErrnoException) => reject(new SecretError(`cannot run ${file}: ${error.code ?? "failed to start"}`)));
        child.once("close", (code, signal) => done(code ?? signal ?? 1));
      }),
      copy(child.stdout, streams.stdout),
      copy(child.stderr, streams.stderr),
    ]);
    return result;
  } finally {
    for (const signal of FORWARDED) process.off(signal, forward);
  }
}

/** Ends this process the way the child ended. */
export function exitLike(result: number | NodeJS.Signals): void {
  if (typeof result === "number") {
    process.exitCode = result;
    return;
  }
  process.exitCode = 128 + constants.signals[result];
  process.kill(process.pid, result);
}
