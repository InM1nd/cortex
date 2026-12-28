import { chmodSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OfflineError } from "./config.ts";
import {
  createSecretStore,
  credentialsPath,
  FallbackSecretStore,
  FileSecretStore,
  FileVaultKeyStore,
  KeychainError,
  KEYCHAIN_SERVICE,
  KeychainVaultKeyStore,
  MacKeychainStore,
  secretAccount,
  VAULT_KEYCHAIN_SERVICE,
  type ExecResult,
} from "./secretStore.ts";
import { tempDir } from "./test/fakes.ts";

const tokens = { accessToken: "header.payload.signature", refreshToken: "refresh-1" };
const account = secretAccount("/tmp/cfg");

/** Emulates the `security` subcommands the store uses. Never runs the real binary. */
function fakeSecurity() {
  const items = new Map<string, string>();
  const calls: { args: readonly string[]; stdin: string | undefined }[] = [];
  const state = { failWith: null as number | null, dropWrites: false };
  const option = (args: readonly string[], name: string) => args[args.indexOf(name) + 1] ?? "";
  const run = async (args: readonly string[], stdin?: string): Promise<ExecResult> => {
    calls.push({ args, stdin });
    if (state.failWith !== null) return { code: state.failWith, stdout: "" };
    const words = args[0] === "-i" ? (stdin ?? "").trim().split(" ") : args;
    const key = `${option(words, "-s")}/${option(words, "-a")}`;
    if (words[0] === "add-generic-password") {
      if (items.has(key) && !words.includes("-U")) return { code: 45, stdout: "" };
      if (!state.dropWrites) items.set(key, option(words, "-w"));
      return { code: 0, stdout: "" };
    }
    const found = items.get(key);
    if (found === undefined) return { code: 44, stdout: "" };
    if (words[0] === "delete-generic-password") items.delete(key);
    return { code: 0, stdout: `${found}\n` };
  };
  return { items, calls, state, run };
}

describe("MacKeychainStore", () => {
  it("round-trips and deletes tokens, with a missing item as null", async () => {
    const security = fakeSecurity();
    const store = new MacKeychainStore(security.run);
    expect(await store.read(account)).toBeNull();
    await store.write(account, tokens);
    expect(await store.read(account)).toEqual(tokens);
    expect([...security.items.keys()]).toEqual([`${KEYCHAIN_SERVICE}/${account}`]);
    await store.delete(account);
    await store.delete(account);
    expect(await store.read(account)).toBeNull();
  });

  it("passes the secret over stdin only, never in argv", async () => {
    const security = fakeSecurity();
    await new MacKeychainStore(security.run).write(account, tokens);
    const secret = [...security.items.values()][0] ?? "";
    const argv = security.calls.flatMap((c) => c.args).join(" ");
    expect(security.calls[0]?.args).toEqual(["-i"]);
    expect(security.calls[0]?.stdin).toContain(secret);
    for (const value of [secret, tokens.accessToken, tokens.refreshToken]) expect(argv).not.toContain(value);
  });

  it("refuses tokens that would overflow the 4096-byte line of `security -i`", async () => {
    const security = fakeSecurity();
    const store = new MacKeychainStore(security.run);
    await expect(store.write(account, { ...tokens, accessToken: "a".repeat(3000) })).rejects.toBeInstanceOf(KeychainError);
    expect(security.calls).toEqual([]);
    await store.write(account, { ...tokens, accessToken: "a".repeat(2500) });
    expect(Buffer.byteLength(security.calls[0]?.stdin ?? "")).toBeLessThan(4096);
  });

  it("detects a write that did not stick, and reports failures as offline without secrets", async () => {
    const security = fakeSecurity();
    const store = new MacKeychainStore(security.run);
    security.state.dropWrites = true;
    await expect(store.write(account, tokens)).rejects.toThrow("read-back mismatch");
    security.state.failWith = 36;
    for (const action of [store.read(account), store.write(account, tokens), store.delete(account)]) {
      const error = await action.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OfflineError);
      expect(String(error)).toContain("exit 36");
      expect(String(error)).not.toContain("refresh-1");
    }
  });
});

describe("FileSecretStore", () => {
  it("writes 0600 inside 0700 and tightens loose permissions on read", async () => {
    const dir = join(tempDir("secrets"), "cortex");
    const store = new FileSecretStore(dir);
    expect(await store.read()).toBeNull();
    await store.write(account, tokens);
    expect(statSync(credentialsPath(dir)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    chmodSync(credentialsPath(dir), 0o644);
    expect(await store.read()).toEqual(tokens);
    expect(statSync(credentialsPath(dir)).mode & 0o777).toBe(0o600);
    await store.delete();
    expect(existsSync(credentialsPath(dir))).toBe(false);
  });
});

describe("FallbackSecretStore", () => {
  it("falls back to the file, prefers it while it is newest, and returns to the Keychain", async () => {
    const dir = tempDir("secrets");
    const security = fakeSecurity();
    const store = new FallbackSecretStore(new MacKeychainStore(security.run), new FileSecretStore(dir));
    await store.write(account, tokens);
    expect(store.backend).toBe("keychain");
    expect(existsSync(credentialsPath(dir))).toBe(false);

    security.state.failWith = 36;
    const rotated = { ...tokens, refreshToken: "refresh-2" };
    await store.write(account, rotated);
    expect(store.backend).toBe("file");
    // The Keychain works again but still holds the spent refresh-1.
    security.state.failWith = null;
    expect(await store.read(account)).toEqual(rotated);
    expect(store.backend).toBe("file");

    await store.write(account, { ...tokens, refreshToken: "refresh-3" });
    expect(store.backend).toBe("keychain");
    expect(existsSync(credentialsPath(dir))).toBe(false);
    expect((await store.read(account))?.refreshToken).toBe("refresh-3");
  });

  it("deletes both copies and does not hide an unreadable Keychain", async () => {
    const dir = tempDir("secrets");
    const security = fakeSecurity();
    const file = new FileSecretStore(dir);
    const store = new FallbackSecretStore(new MacKeychainStore(security.run), file);
    await store.write(account, tokens);
    await file.write(account, tokens);
    await store.delete(account);
    expect(security.items.size).toBe(0);
    expect(existsSync(credentialsPath(dir))).toBe(false);
    security.state.failWith = -1;
    await expect(store.read(account)).rejects.toBeInstanceOf(KeychainError);
  });
});

describe("createSecretStore", () => {
  it("uses the Keychain only on macOS and only without CORTEX_SECRET_BACKEND=file", () => {
    expect(createSecretStore("/x", {}, "darwin").backend).toBe("keychain");
    expect(createSecretStore("/x", { CORTEX_SECRET_BACKEND: "file" }, "darwin").backend).toBe("file");
    expect(createSecretStore("/x", {}, "linux").backend).toBe("file");
    // Guards this suite: the default store must not be the developer's Keychain.
    expect(createSecretStore("/x").backend).toBe("file");
  });

  it("derives a stable account per config directory", () => {
    expect(secretAccount("/tmp/a/../cfg")).toBe(account);
    expect(secretAccount("/tmp/other")).not.toBe(account);
    expect(account).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("vault key stores", () => {
  const key = new Uint8Array(32).fill(0xfb);
  const other = new Uint8Array(32).fill(1);
  const stores = () => {
    const security = fakeSecurity();
    const dir = join(tempDir("vault-key"), "cortex");
    return { security, dir, both: [new KeychainVaultKeyStore(dir, "user-1", security.run), new FileVaultKeyStore(dir, "user-1")] };
  };

  it("round-trip a key and never replace a stored one", async () => {
    for (const store of stores().both) {
      expect(await store.read(), store.location).toBeNull();
      await store.create(key);
      expect(Buffer.from((await store.read())!).equals(key), store.location).toBe(true);
      await expect(store.create(other), store.location).rejects.toThrow();
      expect(Buffer.from((await store.read())!).equals(key), store.location).toBe(true);
      await store.delete();
      expect(await store.read(), store.location).toBeNull();
    }
  });

  it("keep the key apart from the tokens and per user, over stdin or in a 0600 file", async () => {
    const { security, dir, both } = stores();
    for (const store of both) await store.create(key);
    const hex = Buffer.from(key).toString("hex");
    expect(security.calls.flatMap((c) => c.args).join(" ")).not.toContain(hex);
    expect([...security.items.keys()].every((item) => item.startsWith(`${VAULT_KEYCHAIN_SERVICE}/`))).toBe(true);
    expect(await new KeychainVaultKeyStore(dir, "user-2", security.run).read()).toBeNull();
    expect(await new FileVaultKeyStore(dir, "user-2").read()).toBeNull();
    expect(statSync(both[1]!.location).mode & 0o777).toBe(0o600);
    // `brain logout` clears these; the vault key must survive.
    await new FallbackSecretStore(new MacKeychainStore(security.run), new FileSecretStore(dir)).delete(secretAccount(dir));
    for (const store of both) expect(await store.read(), store.location).not.toBeNull();
  });

  it("use the Keychain account that the Mac app looks up", () => {
    // The same vector is in apps/mac/src-tauri/src/vault_key.rs.
    const store = new KeychainVaultKeyStore("/Users/example/.config/cortex", "00000000-0000-4000-8000-00000000a11c", fakeSecurity().run);
    expect(store.location).toMatch(/service dev\.inm1nd\.cortex\.vault, account 30fa41045cdf7fbb24d47438793405d1751beb65276cecd9e651d767b3a0410d$/);
  });

  it("report a write that the Keychain dropped or refused, without the key", async () => {
    const { security, dir } = stores();
    const store = new KeychainVaultKeyStore(dir, "user-1", security.run);
    security.state.dropWrites = true;
    await expect(store.create(key)).rejects.toThrow(/read-back mismatch/);
    security.state.failWith = 36;
    const error = await store.create(key).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KeychainError);
    expect(String(error)).toMatch(/exit 36.*brain secret unlock/);
    expect(String(error)).not.toContain(Buffer.from(key).toString("hex"));
  });
});
