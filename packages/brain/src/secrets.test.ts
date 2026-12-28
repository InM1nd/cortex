import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { looksLikeCredential } from "@cortex/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configPath, createCortexClient, readSession, writeSession, type Session } from "./auth.ts";
import { OfflineError } from "./config.ts";
import { renderMirror } from "./mirror.ts";
import { resetProjectRegistry } from "./repo.ts";
import { secretCommand, type SecretIO } from "./secretCli.ts";
import { createMasker } from "./secretRun.ts";
import { initVault, isInteractive, unlockVault, type SecretContext } from "./secrets.ts";
import { FileVaultKeyStore, type VaultKeyStore } from "./secretStore.ts";
import { ConflictError, SupabaseStore } from "./store.ts";
import { FakeStore, gitCmd, makeNote, makeRepo, tempDir } from "./test/fakes.ts";
import { callTool, type ToolContext } from "./tools.ts";

/** Fake values; no output of an agent-facing surface may contain one. */
const VALUE = "correct-horse-battery";
const ENV_FILE = 'DATABASE_URL="postgres://db.test/app?x=1"\nAPI_KEY=staple-of-fake-key\nMODE=dev\n';
const LEAKS = [VALUE, "postgres://db.test", "staple-of-fake-key"];

let store: FakeStore;
let cwd: string;
let keys: VaultKeyStore;
let printed: string[];
let captured: string;

const sink = (isTTY = false) =>
  Object.assign(
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        captured += chunk.toString("utf8");
        done();
      },
    }),
    { isTTY },
  );

/** Runs `brain secret …`: as a person who answers `answers`, or by default as an agent. */
async function secret(argv: string[], { person = false, answers = [] as string[], stdin = "" } = {}) {
  const io: SecretIO = {
    store: async () => {
      if (store.offline) throw new OfflineError("fetch failed");
      return store;
    },
    keys: () => keys,
    interactive: person,
    cwd,
    prompt: async () => answers.shift() ?? "",
    stdin: Object.assign(Readable.from([Buffer.from(stdin)]), { isTTY: person }),
    print: (line) => printed.push(line),
    streams: { stdout: sink(), stderr: sink() },
  };
  return secretCommand(argv, io);
}

const mcp = async (name: string, args: Record<string, unknown>) => {
  const ctx: ToolContext = { cwd, mirrorDir: tempDir("mirror"), store: async () => store, vaultKeys: () => keys };
  const result = await callTool(ctx, name, args);
  const text = result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  printed.push(text);
  return { text, isError: result.isError === true };
};

const context = (overrides: Partial<SecretContext> = {}): SecretContext => ({ store, keys, interactive: true, client: "test", ...overrides });
const freshKeys = () => new FileVaultKeyStore(join(tempDir("keys"), "cortex"), store.userId);

beforeEach(async () => {
  resetProjectRegistry();
  store = new FakeStore();
  // As the code reports paths; the macOS temp directory is a symlink.
  cwd = realpathSync(makeRepo());
  keys = freshKeys();
  printed = [];
  captured = "";
});

/** A vault with `pw` (value) and `app-env` (env), access as given. */
async function seed(access = false) {
  await initVault(context());
  writeFileSync(join(cwd, ".env"), ENV_FILE);
  await secret(["set", "pw", "--description", "Test password"], { person: true, answers: [VALUE] });
  await secret(["set", "app-env", "--file", ".env"]);
  if (access) for (const name of ["pw", "app-env"]) await secret(["allow", name], { person: true, answers: [name] });
}

describe("show", () => {
  it("prints a value to a person only, even with agent access on, and logs it", async () => {
    await seed(true);
    printed = [];
    await expect(secret(["show", "pw"])).rejects.toThrow(/interactive terminal/);
    expect(printed).toEqual([]);
    expect(store.secretLog.some((l) => l.action === "show")).toBe(false);
    await secret(["show", "pw"], { person: true });
    expect(printed).toEqual([VALUE]);
    expect(store.secretLog.at(-1)?.action).toBe("show");
  });
});

describe("vault", () => {
  it("init shows the code to a person only, and unlock accepts it on a second device", async () => {
    for (const command of ["init", "unlock", "recovery"]) await expect(secret([command]), command).rejects.toThrow(/interactive terminal/);
    expect(store.vault).toBeNull();

    await secret(["init"], { person: true });
    const code = /[0-9A-Z]{4}(?:-[0-9A-Z]{4}){13}/.exec(printed.join())?.[0] ?? "";
    expect(code).not.toBe("");
    const key = Buffer.from((await keys.read())!);
    for (const form of [code, key.toString("hex"), key.toString("base64")]) expect(JSON.stringify(store)).not.toContain(form);

    await secret(["set", "pw"], { person: true, answers: [VALUE] });
    const first = keys;
    keys = freshKeys();
    await expect(secret(["init"], { person: true })).rejects.toThrow(/already has a vault/);
    await expect(secret(["set", "x"], { stdin: "y" })).rejects.toThrow(/locked on this device/);
    await secret(["unlock"], { person: true, answers: [code.toLowerCase()] });
    expect(await keys.read()).toEqual(await first.read());
    await secret(["run", "PW=pw", "--", "true"], { person: true });
    expect(await unlockVault(context(), async () => "unused")).toBe(false);
  });

  it("rejects typos and codes of another vault, and leaves a different key alone", async () => {
    await initVault(context());
    const foreign = await initVault(context({ store: new FakeStore(), keys: freshKeys() }));
    keys = freshKeys();
    await expect(unlockVault(context(), async () => foreign)).rejects.toThrow(/another vault/);
    await expect(unlockVault(context(), async () => foreign.replace(/.$/, (c) => (c === "0" ? "1" : "0")))).rejects.toThrow(/typo/);
    expect(await keys.read()).toBeNull();

    const other = new Uint8Array(32).fill(7);
    await keys.create(other);
    await expect(unlockVault(context(), async () => foreign)).rejects.toThrow(/different vault.*left alone/);
    await expect(secret(["set", "x"], { stdin: "y" })).rejects.toThrow(/different vault/);
    expect(Buffer.from((await keys.read())!).equals(other)).toBe(true);
  });

  it("two devices racing through init end up with one key, and the loser stores none", async () => {
    // Both see no vault before either creates it.
    let waiting = 0;
    let release = () => {};
    const bothLooked = new Promise<void>((done) => (release = done));
    const racing = () =>
      new Proxy(store, {
        get(target, property) {
          if (property !== "getVault" || waiting >= 2) return Reflect.get(target, property, target);
          return async () => {
            if (++waiting === 2) release();
            await bothLooked;
            return null;
          };
        },
      });
    const devices = [freshKeys(), freshKeys()];
    const results = await Promise.allSettled(devices.map((k) => initVault(context({ store: racing(), keys: k }))));
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const winner = results.findIndex((r) => r.status === "fulfilled");
    expect(await devices[winner]!.read()).not.toBeNull();
    expect(await devices[1 - winner]!.read()).toBeNull();
    expect(String((results[1 - winner] as PromiseRejectedResult).reason)).toMatch(/brain secret unlock/);
  });

  it("an init cut off by the network keeps its key and finishes on the next try", async () => {
    vi.spyOn(store, "createVault").mockRejectedValueOnce(new OfflineError("fetch failed"));
    await expect(initVault(context())).rejects.toThrow(OfflineError);
    const key = await keys.read();
    expect(key).not.toBeNull();
    await initVault(context());
    expect(await keys.read()).toEqual(key);
    // The row exists although its answer was lost.
    vi.spyOn(store, "getVault").mockResolvedValueOnce(null);
    vi.spyOn(store, "createVault").mockRejectedValueOnce(new ConflictError("duplicate"));
    await expect(initVault(context())).resolves.toMatch(/^[0-9A-Z-]{69}$/);
  });

  it("logout removes the session, keeps the vault key and says so", async () => {
    const dir = join(tempDir("logout"), "cortex");
    const session: Session = { url: "https://cortex.test", anonKey: "a", accessToken: "t", refreshToken: "r", expiresAt: 0, userId: store.userId, email: null };
    await writeSession(dir, session);
    const vaultKey = new FileVaultKeyStore(dir, store.userId);
    await vaultKey.create(new Uint8Array(32).fill(9));
    const env = { PATH: process.env.PATH, CORTEX_CONFIG_DIR: dir, CORTEX_SECRET_BACKEND: "file" };
    const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(new URL("./cli.ts", import.meta.url)), "logout"], { env });
    expect(stdout).toContain(vaultKey.location);
    expect(stdout).not.toContain("0909");
    expect(await readSession(dir)).toBeNull();
    expect(existsSync(configPath(dir))).toBe(false);
    expect(Buffer.from((await vaultKey.read())!).equals(new Uint8Array(32).fill(9))).toBe(true);
  });

  it("counts a pseudo-terminal of a coding agent as non-interactive", () => {
    const tty = [{ isTTY: true }, { isTTY: true }];
    expect(isInteractive({}, tty)).toBe(true);
    for (const name of ["CODEX_CI", "T3CODE_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID"]) expect(isInteractive({ [name]: "1" }, tty), name).toBe(false);
    expect(isInteractive({}, [{ isTTY: true }, {}])).toBe(false);
  });
});

describe("agent access", () => {
  const denied = /agent access to "(pw|app-env)" is off: ask the user to run `brain secret allow \1`/;

  it("is off by default for the CLI and MCP, and nothing is released, changed or logged", async () => {
    await seed();
    const before = JSON.stringify([store.secrets, store.secretLog]);
    writeFileSync(join(cwd, "new.txt"), "replacement");
    writeFileSync(join(cwd, ".gitignore"), "out\n");
    for (const argv of [
      ["run", "PW=pw", "--", "env"],
      ["run", "app-env", "--", "env"],
      ["write", "pw", "--to", "out"],
      ["set", "pw", "--file", "new.txt", "--kind", "value"],
    ]) {
      await expect(secret(argv), argv.join(" ")).rejects.toThrow(denied);
    }
    expect((await mcp("brain_secret_write", { name: "pw", path: "out" })).text).toMatch(denied);
    expect((await mcp("brain_secret_save", { name: "pw", file_path: "new.txt" })).text).toMatch(denied);
    await expect(secret(["allow", "pw"])).rejects.toThrow(/interactive terminal/);
    await expect(secret(["rm", "pw"])).rejects.toThrow(/interactive terminal/);
    expect(JSON.stringify([store.secrets, store.secretLog])).toBe(before);
    expect(existsSync(join(cwd, "out"))).toBe(false);
    expect(captured).toBe("");
  });

  it("allow needs the typed name; deny does not; both take effect at once", async () => {
    await seed();
    await expect(secret(["allow", "pw"], { person: true, answers: ["y"] })).rejects.toThrow(/cancelled/);
    expect(store.secrets[0]?.agent_access).toBe(false);
    await secret(["allow", "pw"], { person: true, answers: ["pw"] });
    expect(await secret(["run", "PW=pw", "--", "true"])).toBe(0);
    await secret(["deny", "pw"]);
    await expect(secret(["run", "PW=pw", "--", "true"])).rejects.toThrow(denied);
    expect(store.secretLog.slice(-3).map((l) => l.action)).toEqual(["allow", "run", "deny"]);
  });

  it("an agent may create a secret, off, and replace one only while access is on", async () => {
    await seed();
    writeFileSync(join(cwd, "token.txt"), "agent-made-value\n");
    const saved = await mcp("brain_secret_save", { name: "agent-token", file_path: "token.txt", kind: "value", description: "From an agent" });
    expect(saved).toMatchObject({ isError: false, text: expect.stringMatching(/saved secret agent-token; agent access off[^]*still exists: .*token\.txt/) });
    expect(store.secrets.at(-1)).toMatchObject({ name: "agent-token", agent_access: false, project_key: "github.com/me/app", filename: "token.txt" });
    expect((await mcp("brain_secret_save", { name: "agent-token", file_path: "token.txt" })).text).toMatch(/is off/);

    await secret(["allow", "agent-token"], { person: true, answers: ["agent-token"] });
    expect((await mcp("brain_secret_save", { name: "agent-token", file_path: "token.txt", kind: "value" })).text).toMatch(/updated.*access on/);
    expect(store.secrets.at(-1)).toMatchObject({ description: "From an agent", project_key: "github.com/me/app" });

    // Access taken away between the check and the write.
    const update = store.updateSecret.bind(store);
    vi.spyOn(store, "updateSecret").mockImplementationOnce(async (...args) => {
      store.secrets.at(-1)!.agent_access = false;
      return update(...args);
    });
    expect((await mcp("brain_secret_save", { name: "agent-token", file_path: "token.txt" })).text).toMatch(/nothing was saved/);
  });

  it("a person confirms a replacement and a deletion", async () => {
    await seed();
    const sealed = store.secrets[0]!.ciphertext;
    await expect(secret(["set", "pw"], { person: true, answers: ["new-value", "no"] })).rejects.toThrow(/cancelled/);
    expect(store.secrets[0]!.ciphertext).toBe(sealed);
    await secret(["set", "pw"], { person: true, answers: ["new-value", "pw"] });
    expect(store.secrets[0]!.ciphertext).not.toBe(sealed);
    await expect(secret(["rm", "pw"], { person: true, answers: ["x"] })).rejects.toThrow(/cancelled/);
    await secret(["rm", "pw"], { person: true, answers: ["pw"] });
    expect(store.secrets.map((s) => s.name)).toEqual(["app-env"]);
  });
});

describe("no value leaves through an agent-facing surface", () => {
  it("not in results, errors, printed lines, stored rows, the log or captured output", async () => {
    await seed(true);
    writeFileSync(join(cwd, ".gitignore"), "out*\n");
    await mcp("brain_secret_list", {});
    await mcp("brain_secret_save", { name: "copy", file_path: ".env" });
    await mcp("brain_secret_save", { name: "inline", value: VALUE });
    await mcp("brain_secret_save", { name: VALUE.toUpperCase(), file_path: ".env" });
    await mcp("brain_secret_save", { name: "bad-env", file_path: "bad.env" });
    writeFileSync(join(cwd, "bad.env"), `OK=1\n${VALUE}\n`);
    expect((await mcp("brain_secret_save", { name: "bad-env", file_path: "bad.env" })).text).toMatch(/line 2/);
    const written = await mcp("brain_secret_write", { name: "app-env", path: "out.env" });
    expect(written.text).toBe(`wrote ${join(cwd, "out.env")} (0600): DATABASE_URL, API_KEY, MODE`);
    expect(readFileSync(join(cwd, "out.env"), "utf8")).toBe(ENV_FILE);
    await mcp("brain_secret_write", { name: "pw", path: "out.env" });

    const show = 'console.log(process.env.PW, process.env.API_KEY); console.error(process.env.DATABASE_URL, process.env.MODE)';
    expect(await secret(["run", "PW=pw", "app-env", "--", process.execPath, "-e", show])).toBe(0);
    expect(captured).toContain("*** ***\n");
    expect(captured).toContain("*** dev\n");
    await secret(["list"]);
    await secret(["log"]);

    store.secrets[0]!.ciphertext = store.secrets[1]!.ciphertext;
    printed.push(String(await secret(["run", "PW=pw", "--", "env"]).catch((e: unknown) => e)));
    expect(printed.at(-1)).toMatch(/cannot decrypt/);

    const everything = JSON.stringify([printed, captured, store.secrets, store.secretLog, store.vault, store.notes, store.captures]);
    for (const leak of LEAKS) expect(everything).not.toContain(leak);
    // Useful all the same: the agent sees which secrets and variables exist.
    expect(printed.join("\n")).toContain("app-env · env · github.com/me/app · agent access on · .env · DATABASE_URL, API_KEY, MODE");
  });

  it("fails clearly offline and keeps nothing on disk", async () => {
    await seed(true);
    store.offline = true;
    await expect(secret(["run", "PW=pw", "--", "true"])).rejects.toThrow(OfflineError);
    expect((await mcp("brain_secret_list", {})).text).toMatch(/^offline: /);
    expect(readdirSync(join((keys as FileVaultKeyStore).location, ".."))).toHaveLength(1);
  });

  it("rejects values in argv and credentials in the metadata", async () => {
    await seed(true);
    const rejects = async (argv: string[], pattern: RegExp, stdin = "some-value") => {
      const error = await secret(argv, { stdin }).catch((e: unknown) => e);
      expect(String(error), argv.join(" ")).toMatch(pattern);
      expect(String(error)).not.toMatch(/hunter2|some-value/);
    };
    await rejects(["set", "x", "hunter2"], /shell history/);
    await rejects(["set", "x", "--value=hunter2"], /Unknown option '--value'/);
    await rejects(["set", "Hunter2!"], /secret name is at most/);
    await rejects(["set", "x", "--description", "password: hunter2"], /unencrypted/);
    await rejects(["set", "x", "--description", "it is some-value"], /unencrypted/);
    await rejects(["set", "x-some-value"], /unencrypted/);
    await rejects(["set", "x", "--description", "a\nb"], /control characters/);
    await rejects(["set", "x"], /empty/, "\n");
    await rejects(["set", "x", "--kind", "env"], /line 1/, "MIIEvQ+fake/some-value==");
    await rejects(["run", "pw", "--", "true"], /name its variable, VAR=pw/);
    await rejects(["run", "X=app-env", "--", "true"], /own variable names/);
    expect(store.secrets).toHaveLength(2);
  });

  it("metadata patterns cover what the repository scanner knows", async () => {
    // @ts-expect-error plain JavaScript without types
    const { RULES } = (await import("../../../scripts/security-scan.mjs")) as { RULES: [string, RegExp][] };
    const a = "a1B2c3D4e5".repeat(5);
    const samples: Record<string, string> = {
      "private-key": `-----BEGIN PRIVATE ${"KEY"}-----`,
      "anthropic-key": `sk-ant-${a}`,
      "openai-key": `sk-${a}`,
      "google-api-key": `AIza${a.slice(0, 35)}`,
      "github-token": `ghp_${a}`,
      "slack-token": `xoxb-${a}`,
      "aws-access-key": `AKIA${"ABCD1234".repeat(2)}`,
      jwt: `eyJ${a}.eyJ${a}.${a}`,
    };
    for (const [rule, sample] of Object.entries(samples)) {
      expect(RULES.find(([name]) => name === rule)?.[1].test(sample), rule).toBe(true);
      expect(looksLikeCredential(sample), rule).toBe(true);
    }
  });
});

describe("masking", () => {
  const mask = async (values: string[], chunks: (string | Buffer)[]) => {
    const parts: Buffer[] = [];
    for await (const part of Readable.from(chunks.map((c) => Buffer.from(c))).pipe(createMasker(values))) parts.push(part as Buffer);
    return Buffer.concat(parts).toString("utf8");
  };
  const collapse = (text: string) => text.replace(/\*+/g, "*");

  it("finds a value at every chunk split, byte by byte, and in multi-byte text", async () => {
    const text = Buffer.from("до пароль🔑секрет после; пароль🔑секрет.");
    for (let i = 0; i <= text.length; i++) {
      expect(await mask(["пароль🔑секрет"], [text.subarray(0, i), text.subarray(i)]), `split ${i}`).toBe("до *** после; ***.");
    }
    expect(await mask(["пароль🔑секрет"], Array.from(text, (b) => Buffer.from([b])))).toBe("до *** после; ***.");
  });

  it("covers overlapping, nested, repeated and multi-line values, and releases near misses", async () => {
    for (const chunks of [["xabcdefx"], ["xabcd", "efx"], ["xab", "cde", "fx"], [..."xabcdefx"]]) {
      expect(collapse(await mask(["abcd", "cdef"], chunks)), chunks.join("|")).toBe("x*x");
      expect(collapse(await mask(["abc", "abcdef"], chunks)), chunks.join("|")).toBe("x*x");
    }
    expect(collapse(await mask(["aaaa"], [..."aaaaaaaab"]))).toBe("*b");
    expect(await mask(["abcd"], ["xabc", "xab", "cd", "ab"])).toBe("xabcx***ab");
    expect(await mask(["first-line\nsecond-line"], ["  first-line\r\n  second-line\r\n"])).toBe("  ***\r\n  ***\r\n");
  });

  it("does not hold back ordinary output", async () => {
    const masker = createMasker(["secret-value"]);
    masker.write("Continue? ");
    expect(String(masker.read())).toBe("Continue? ");
  });
});

describe("brain secret run", () => {
  it("passes arguments without a shell, keeps the parent environment clean and returns the exit code", async () => {
    await seed(true);
    const script = "require('fs').writeFileSync(process.argv[1], JSON.stringify([process.env, process.argv.slice(2)])); process.exit(7)";
    const file = join(cwd, "seen.json");
    expect(await secret(["run", "MY_PW=pw", "app-env", "--", process.execPath, "-e", script, file, "$MY_PW; echo `id`", "--"])).toBe(7);
    const [env, args] = JSON.parse(readFileSync(file, "utf8")) as [Record<string, string>, string[]];
    expect(env).toMatchObject({ MY_PW: VALUE, API_KEY: "staple-of-fake-key", MODE: "dev", PATH: process.env.PATH });
    expect(args).toEqual(["$MY_PW; echo `id`", "--"]);
    expect(process.env.MY_PW).toBeUndefined();
    await expect(secret(["run", "MY_PW=pw", "--", "no-such-command-here"])).rejects.toThrow("cannot run no-such-command-here: ENOENT");
    await expect(secret(["run", "MODE=pw", "app-env", "--", "true"])).rejects.toThrow(/MODE is set by both "pw" and "app-env"/);
  });

  it("forwards signals to the child and ends the way it ended", async () => {
    const program = `
      import { exitLike, runWithSecrets } from ${JSON.stringify(new URL("./secretRun.ts", import.meta.url).href)};
      const child = "process.on('SIGTERM', () => { console.log('got TERM'); process.kill(process.pid, 'SIGKILL') }); console.log('ready'); setInterval(() => {}, 1000)";
      exitLike(await runWithSecrets([process.execPath, "-e", child], { env: {}, values: [] }, false));`;
    const parent = spawn(process.execPath, ["--input-type=module", "-e", program], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    parent.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output === "ready\n") parent.kill("SIGTERM");
    });
    const signal = await new Promise((done) => parent.on("close", (_code, s) => done(s)));
    expect(output).toBe("ready\ngot TERM\n");
    expect(signal).toBe("SIGKILL");
  }, 20_000);
});

describe("files", () => {
  const save = (file_path: string) => mcp("brain_secret_save", { name: "from-file", file_path });

  it("writes only a new 0600 file that git ignores", async () => {
    await seed(true);
    const write = (path: string, ...flags: string[]) => secret(["write", "pw", "--to", path, ...flags]);
    writeFileSync(join(cwd, ".gitignore"), "*.secret\nignored/\ntracked.secret\n");
    writeFileSync(join(cwd, "tracked.secret"), "old");
    gitCmd(cwd, "add", "-f", "tracked.secret");

    await write("a.secret");
    expect(readFileSync(join(cwd, "a.secret"), "utf8")).toBe(VALUE);
    expect(statSync(join(cwd, "a.secret")).mode & 0o777).toBe(0o600);
    await expect(write("a.secret")).rejects.toThrow(/file exists/);
    writeFileSync(join(cwd, "a.secret"), "old", { mode: 0o644 });
    await write("a.secret", "--force");
    expect(readFileSync(join(cwd, "a.secret"), "utf8")).toBe(VALUE);
    expect(statSync(join(cwd, "a.secret")).mode & 0o777).toBe(0o600);

    await expect(write("tracked.secret", "--force")).rejects.toThrow(/tracked by git/);
    await expect(write("plain.txt")).rejects.toThrow(/\.gitignore/);
    await expect(write(".git/plain.secret")).rejects.toThrow(/\.gitignore/);
    await expect(write("missing/x.secret")).rejects.toThrow(/directory not found/);
    mkdirSync(join(cwd, "dir.secret"));
    await expect(write("dir.secret", "--force")).rejects.toThrow(/not a regular file/);

    const outside = tempDir("outside");
    symlinkSync(join(cwd, "a.secret"), join(outside, "link"));
    symlinkSync(join(outside, "nowhere"), join(outside, "dangling"));
    for (const name of ["link", "dangling"]) await expect(write(join(outside, name), "--force")).rejects.toThrow(/symlink/);
    // A symlinked directory does not hide the repository behind it.
    symlinkSync(cwd, join(outside, "repo"));
    await expect(write(join(outside, "repo", "plain.txt"))).rejects.toThrow(/\.gitignore/);
    await write(join(outside, "fine"));
    expect(readFileSync(join(outside, "fine"), "utf8")).toBe(VALUE);
    expect([...readdirSync(cwd), ...readdirSync(outside)].filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("brain_secret_save takes only a regular file inside the working directory", async () => {
    await seed();
    const outside = tempDir("outside");
    writeFileSync(join(outside, "x.txt"), "outside");
    symlinkSync(join(outside, "x.txt"), join(cwd, "escape.txt"));
    symlinkSync(outside, join(cwd, "escape-dir"));
    for (const path of [join(outside, "x.txt"), "escape.txt", "escape-dir/x.txt", relative(cwd, join(outside, "x.txt")), "."]) {
      expect((await save(path)).text, path).toMatch(/outside the working directory/);
    }
    mkdirSync(join(cwd, "sub"));
    expect((await save("sub")).text).toMatch(/not a regular file/);
    expect((await save("nope")).text).toMatch(/not found/);
    writeFileSync(join(cwd, "big"), "");
    expect((await save("big")).text).toMatch(/empty/);
    truncateSync(join(cwd, "big"), 64 * 1024 + 1);
    expect((await save("big")).text).toMatch(/larger than 64 KB/);
    symlinkSync(join(cwd, ".env"), join(cwd, "sub", ".env.local"));
    expect(await save("sub/.env.local")).toMatchObject({ isError: false });
    expect(store.secrets.at(-1)).toMatchObject({ kind: "env", filename: ".env.local", env_names: ["DATABASE_URL", "API_KEY", "MODE"] });
    expect(existsSync(join(cwd, ".env"))).toBe(true);
  });
});

describe("isolation from notes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("search, get, graph and captures never see a secret", async () => {
    await seed(true);
    store.notes.push(makeNote({ slug: "ordinary", project_key: "_shared" }));
    for (const [name, args] of [
      ["brain_search", { query: "app-env", project: "*" }],
      ["brain_search", { query: "", project: "*" }],
      ["brain_get", { ids: [store.secrets[0]!.id] }],
      ["brain_get_graph", {}],
    ] as const) {
      expect((await mcp(name, args)).text, name).not.toMatch(/app-env|DATABASE_URL|\bpw\b/);
    }
    expect([store.captures, store.attachments, [...store.uploads]]).toEqual([[], [], []]);
  });

  it("the mirror asks the server for notes, projects, links and attachments only", async () => {
    const tables: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      tables.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
      return Response.json([]);
    });
    const session: Session = { url: "https://cortex.test", anonKey: "a", accessToken: "t", refreshToken: "r", expiresAt: 0, userId: "u", email: null };
    const data = await new SupabaseStore({ session, client: createCortexClient(session) }).fetchMirrorData();
    expect(tables.sort()).toEqual(["attachments", "links", "notes", "projects"].map((t) => `/rest/v1/${t}`));
    expect([...renderMirror(data).files.values()].join()).not.toMatch(/secret/i);
  });
});
