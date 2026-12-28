import { createKeyCheck, decryptSecret, encryptSecret, MAX_SECRET_BYTES } from "@cortex/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockClient } from "../dev/mockClient.ts";
import { MOCK_USER } from "../dev/mockData.ts";
import { MOCK_VAULT_KEY } from "../dev/mockVault.ts";
import { ValueRow } from "../views/SecretsView.tsx";
import { filterSecrets, keepLineEndings, REVEAL_SECONDS, secretErrorText, SecretConflictError, SecretsSession, type SecretDraft, type SecretMeta } from "./secrets.ts";
import type { CortexClient } from "./supabase.ts";
import type { SecretDevice } from "./vaultKey.ts";

/** Made by packages/brain (`initVault`, `saveSecret`) with the mock key, so both sides keep reading each other. */
const CLI = {
  recoveryCode: "000G-40R4-0M30-E209-185G-R38E-1W81-24GK-2GAH-C5RR-34D1-P70X-3RFP-63ED",
  vault: {
    key_check:
      "AsE4cK002WM1YyuyioUKkNhPxxoz+aH0TRfVNCSUz4ZLlEm3NmDNqfj+LiGHHA3HjdD6fF5tTqM/Ekh45PKJaIAuSqXMWuOEF466SBni1bUDA9" +
      "FmsqKOkftprSHJ0kfWf7SagFQnN1xLTX2A1R+iz7oofp7k4oOZZ02hKzEXIWvve3RJT7Eg3aQGN+rOQu/l9NtELFOwZB677jyTPoRFJvIBWBqi" +
      "bGi1QwlvwLcWdtIxG0cXBWaizVEurqrkZxAOn7gBPF9AawxF9n6l1Ct7g9+AMVmfg1y/7f6ezwIieay0FPKNC2aYdzMyt5F7/misZ5NEqekme5" +
      "OcgscUJ9C5TSYRF/UeRbzNmJjdZ6WuSoU=",
    nonce: "baHLe59O27hj02V6",
    crypto_version: 1,
  },
  secret: {
    id: "d12c1e19-c157-4269-9d90-a0b0815b57fb",
    name: "cli-env",
    kind: "env",
    env_names: ["FROM_CLI"],
    ciphertext:
      "1vHNzqJ7OhAj8CyuSg9NPfOE82RD7lipGIn+MAfAFWkcWETiya/S3p/AhIDAY5IO30dDm9I4vKpWZfHPVX6WhFObqXgf0P9j2KIHYD+DqRhAqt" +
      "7UoLW1Jo46nmdZrFSBBsF7XmfY2L0Dfsum0yy2YWI5GMGraFhmRTot5YUBbatdXOhF8RvJ9R6BQbas0T2bP0Xl3xUWn8H5qnOFaWHot/R36fOD" +
      "WFizAiBiHg9Ezkz7W3sQ0B3Uaq0U6tw08Alrq/CiiyaNjv3z6+tEVsIu4JdCkKR2KBSr4gZblGzIPSmWMZSy7tK+FPxT5Xu97oMlZTixAYKLY1" +
      "1mIgWVW3Rx4UnEwW9lyotC5RS26kqM0LA=",
    nonce: "svIbpncYUrNMHKnN",
    crypto_version: 1,
  },
  text: "# fake\nFROM_CLI='works'\n",
} as const;

const PASSWORD = "correct horse battery staple";
const bytes = (text: string) => new TextEncoder().encode(text);
const draft = (data: string | null, over: Partial<SecretDraft> = {}) =>
  ({ kind: "value", description: "", project_key: null, filename: null, ...over, data: data === null ? null : bytes(data) }) as SecretDraft & { data: Uint8Array };

type Op = "select" | "insert" | "update" | "delete";
type Query = Record<Op, (...args: unknown[]) => unknown>;

/** The mock client, with every operation written down and some made to fail. */
function setup({ key = MOCK_VAULT_KEY as Uint8Array | null, revealMs = 60_000 } = {}) {
  const client = createMockClient();
  const ops: string[] = [];
  const fail = new Map<string, string>();
  const from = client.from.bind(client) as unknown as (table: string) => Query;
  const spied = ((table: string) => {
    const query = from(table);
    let named = false;
    for (const op of ["insert", "update", "delete", "select"] as const) {
      const real = query[op].bind(query);
      query[op] = (...args) => {
        const result = real(...args);
        if (named) return result;
        named = true;
        ops.push(`${table}:${op}${table === "secret_access_log" && op === "insert" ? `:${(args[0] as { action: string }).action}` : ""}`);
        const message = fail.get(`${table}:${op}`);
        return message === undefined ? result : Object.assign(result as object, { then: (done: (r: unknown) => unknown) => Promise.resolve({ data: null, error: { message } }).then(done) });
      };
    }
    return query;
  }) as unknown as CortexClient["from"];
  const copied: string[] = [];
  const created: Uint8Array[] = [];
  const device: SecretDevice = {
    readKey: vi.fn(async () => key && Uint8Array.from(key)),
    createKey: vi.fn(async (_userId, bytes) => void created.push(Uint8Array.from(bytes))),
    copy: async (text) => void (ops.push("copy"), copied.push(text)),
  };
  const session = new SecretsSession({ ...client, from: spied } as CortexClient, MOCK_USER.id, device, revealMs);
  const get = (name: string): SecretMeta => session.getState().secrets!.find((s) => s.name === name)!;
  return { client, session, device, ops, fail, copied, created, get };
}

async function open(options?: Parameters<typeof setup>[0]) {
  const all = setup(options);
  await all.session.load();
  all.ops.length = 0;
  return all;
}

const stored: string[] = [];
beforeEach(() => {
  stored.length = 0;
  vi.stubGlobal("localStorage", { getItem: () => null, removeItem: () => {}, setItem: (key: string, value: string) => void stored.push(key, value) });
  for (const method of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, method).mockImplementation((...args) => void stored.push(args.join(" ")));
});
afterEach(() => {
  // No test here may leave anything in storage or the console, plaintext or not.
  expect(stored).toEqual([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reveal", () => {
  it("starts hidden, with metadata only, and hides again by itself", async () => {
    const { session, get } = await open({ revealMs: 30 });
    expect(REVEAL_SECONDS).toBeLessThanOrEqual(30);
    expect(session.getState()).toMatchObject({ status: "ready", revealed: null });
    expect(JSON.stringify(session.getState())).not.toMatch(/ciphertext|nonce|not-a-real-key/);
    const id = get("demo-db-password").id;
    expect(await session.reveal(id)).toBe(true);
    expect(session.getState().revealed).toEqual({ id, variable: null, text: PASSWORD });
    await vi.waitFor(() => expect(session.getState().revealed).toBeNull());
    expect(JSON.stringify(session.getState())).not.toContain(PASSWORD);
  });

  it("logs before the value is decrypted, for each reveal and each copy", async () => {
    const { session, client, get, ops, copied } = await open();
    const { id } = get("demo-db-password");
    const real = crypto.subtle.decrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "decrypt").mockImplementation((...args) => (ops.push("decrypt"), real(...args)));
    await session.reveal(id);
    await session.copy(id);
    const once = ["secrets:select", "secret_access_log:insert:show", "decrypt"];
    expect(ops).toEqual([...once, ...once, "copy"]);
    expect(copied).toEqual([PASSWORD]);
    const { data } = await client.from("secret_access_log").select("*").eq("secret_id", id).eq("action", "show");
    expect(data).toMatchObject([{ client: "mac-app", secret_name: "demo-db-password" }, { client: "mac-app" }]);
  });

  it("gives no value when the log cannot be written", async () => {
    const { session, get, fail, copied, ops } = await open();
    const secret = get("demo-db-password");
    fail.set("secret_access_log:insert", "permission denied");
    const decrypt = vi.spyOn(crypto.subtle, "decrypt");
    for (const attempt of [() => session.reveal(secret.id), () => session.copy(secret.id), () => session.readForEdit(secret)]) {
      await expect(attempt()).rejects.toThrow(/nothing was done.*permission denied/);
    }
    expect(decrypt).not.toHaveBeenCalled();
    expect(session.getState().revealed).toBeNull();
    expect(copied).toEqual([]);
    // Changes stop as well.
    ops.length = 0;
    await expect(session.remove(secret)).rejects.toThrow(/nothing was done/);
    await expect(session.update(secret, draft("other-fake"))).rejects.toThrow(/nothing was done/);
    await expect(session.setAgentAccess(secret, true)).rejects.toThrow(/nothing was done/);
    expect(ops.filter((op) => /^secrets:(update|delete|insert)/.test(op))).toEqual([]);
  });

  it("drops a value that arrives after hiding or leaving", async () => {
    const { session, get, copied } = await open();
    const secret = get("demo-db-password");
    const late = [session.reveal(secret.id), session.readForEdit(secret)];
    session.hide(); // What the view does when the window is hidden.
    expect(await Promise.all(late)).toEqual([false, null]);
    const copy = session.copy(secret.id);
    session.dispose();
    await copy.catch(() => undefined);
    expect(copied).toEqual([]);
    expect(session.getState().revealed).toBeNull();
  });

  it("shows one variable of an env secret and keeps the others hidden", async () => {
    const { session, get, copied } = await open();
    const { id, env_names } = get("cortex-env");
    expect(env_names).toEqual(["DATABASE_URL", "API_KEY", "MODE", "GREETING"]);
    await session.reveal(id, "GREETING");
    expect(session.getState().revealed).toEqual({ id, variable: "GREETING", text: "two\nlines" });
    expect(JSON.stringify(session.getState())).not.toContain("not-a-real-key");
    await session.copy(id, "API_KEY");
    expect(copied).toEqual(["not-a-real-key"]);
    await expect(session.reveal(id, "GONE")).rejects.toThrow(/no longer has a variable GONE/);
  });

  it("renders a row masked, and as text once revealed", () => {
    const row = (text: string | null) =>
      renderToStaticMarkup(createElement(ValueRow, { variable: "API_KEY", text, onReveal: () => {}, onHide: () => {}, onCopy: () => {} }));
    expect(row(null)).toContain("••••");
    expect(row(null)).toContain('aria-label="Reveal API_KEY"');
    expect(row("<img src=x>")).toContain("&lt;img src=x&gt;");
    expect(row("<img src=x>")).toContain('aria-label="Hide API_KEY"');
  });
});

describe("vault", () => {
  it("drops the key and everything on screen when the view is left or the user signs out", async () => {
    const { session, get, device } = await open();
    const secret = get("demo-db-password");
    await session.reveal(secret.id);
    session.dispose();
    expect(session.getState()).toMatchObject({ status: "loading", secrets: null, revealed: null });
    await expect(session.reveal(secret.id)).rejects.toThrow(/locked/);
    await session.load();
    expect(session.getState().status).toBe("ready");
    expect(device.readKey).toHaveBeenCalledTimes(2);
  });

  it("keeps the key only in a form that cannot be read back", async () => {
    const imported = vi.spyOn(crypto.subtle, "importKey");
    const raw = Uint8Array.from(MOCK_VAULT_KEY);
    const { session, device } = setup();
    device.readKey = async () => raw;
    await session.load();
    expect(session.getState().status).toBe("ready");
    expect(raw.every((byte) => byte === 0)).toBe(true);
    // The mock's own seeding also goes through here; every import is non-extractable.
    expect(imported.mock.calls.every((call) => (call as unknown[])[3] === false)).toBe(true);
  });

  it("is locked without a key: metadata shows, values and changes do not", async () => {
    const { session, get, ops, device } = await open({ key: null });
    expect(session.getState().status).toBe("locked");
    const secret = get("demo-db-password");
    for (const attempt of [() => session.reveal(secret.id), () => session.copy(secret.id), () => session.create("x", draft("fake")), () => session.update(secret, draft(null))]) {
      await expect(attempt()).rejects.toThrow(/locked/);
    }
    expect(ops).toEqual([]);
    expect(device.createKey).not.toHaveBeenCalled();
  });

  it("unlocks with the recovery code of the CLI, and with nothing else", async () => {
    const { session, get, device, created } = await open({ key: null });
    await expect(session.unlock(CLI.recoveryCode.replace("000G", "000H"))).rejects.toThrow(/typo/);
    await expect(session.unlock("nonsense")).rejects.toThrow(/letters and digits/);
    // A valid code of another vault (32 zero bytes).
    const { encodeRecoveryCode } = await import("@cortex/core");
    await expect(session.unlock(await encodeRecoveryCode(new Uint8Array(32)))).rejects.toThrow(/another vault/);
    expect(device.createKey).not.toHaveBeenCalled();
    expect(session.getState().status).toBe("locked");

    await session.unlock(CLI.recoveryCode.toLowerCase());
    expect(created).toEqual([MOCK_VAULT_KEY]);
    expect(session.getState().status).toBe("ready");
    expect(await session.reveal(get("demo-db-password").id)).toBe(true);
  });

  it("stays locked when the Keychain does not take the key", async () => {
    const { session, device } = await open({ key: null });
    device.createKey = () => Promise.reject("this Mac already holds a different vault key");
    await expect(session.unlock(CLI.recoveryCode)).rejects.toBe("this Mac already holds a different vault key");
    expect(session.getState().status).toBe("locked");
  });

  it("leaves the key of another vault alone", async () => {
    const { session, device, get } = await open({ key: new Uint8Array(32).fill(7) });
    expect(session.getState().status).toBe("wrongKey");
    await expect(session.reveal(get("demo-db-password").id)).rejects.toThrow(/locked/);
    expect(device.createKey).not.toHaveBeenCalled();
  });

  it("tells a missing vault, a refused Keychain and an unreachable server apart", async () => {
    const none = setup();
    none.fail.set("secret_vaults:select", "TypeError: Load failed");
    await none.session.load();
    expect(none.session.getState()).toMatchObject({ status: "unavailable", secrets: null, error: expect.stringMatching(/reach the server/) });

    const refused = setup();
    refused.device.readKey = vi.fn(() => Promise.reject("macOS Keychain refused to read the vault key (exit 128)"));
    await refused.session.load();
    expect(refused.session.getState()).toMatchObject({ status: "unavailable", error: "macOS Keychain refused to read the vault key (exit 128)" });
    expect(refused.session.getState().secrets?.length).toBe(4);
    await refused.session.refresh(); // Focus comes back after the prompt: do not prompt again.
    expect(refused.device.readKey).toHaveBeenCalledTimes(1);
    await refused.session.load(); // "Check again"
    expect(refused.device.readKey).toHaveBeenCalledTimes(2);

    const empty = setup();
    await empty.client.from("secret_vaults").delete().eq("owner_id", MOCK_USER.id);
    await empty.session.load();
    expect(empty.session.getState().status).toBe("setup");
    expect(empty.device.readKey).not.toHaveBeenCalled();
  });

  it("reads the Keychain once for overlapping loads", async () => {
    const { session, device } = setup();
    await Promise.all([session.load(), session.refresh(), session.load()]);
    expect(device.readKey).toHaveBeenCalledTimes(1);
  });
});

describe("changes", () => {
  it("creates with access off, logs first, and never sends plaintext", async () => {
    const { session, client, ops } = await open();
    const saved = await session.create("new-env", draft("A=fake-one\n# keep me\nB=2\n", { kind: "env", description: "Fake", project_key: "inm1nd/cortex", filename: ".env" }));
    expect(saved).toMatchObject({ name: "new-env", env_names: ["A", "B"], agent_access: false, filename: ".env" });
    expect(ops).toEqual(["secrets:select", "secret_access_log:insert:create", "secrets:insert"]);
    const { data } = await client.from("secrets").select("*").eq("id", saved.id);
    expect(JSON.stringify(data)).not.toMatch(/fake-one|keep me/);
    expect(await session.readForEdit(saved)).toBe("A=fake-one\n# keep me\nB=2\n");
  });

  it("refuses what the CLI refuses, before anything is logged, without repeating the value", async () => {
    const { session, get, ops } = await open();
    const secret = get("demo-db-password");
    const attempts: [RegExp, () => Promise<unknown>][] = [
      [/lowercase letters/, () => session.create("Bad Name", draft("fake-value"))],
      [/value is empty/, () => session.create("x", draft(""))],
      [/at most 65536 bytes/, () => session.create("x", draft("a".repeat(MAX_SECRET_BYTES + 1)))],
      [/description looks like it contains a credential/, () => session.create("x", draft("fake-value", { description: "it is fake-value" }))],
      [/line 2: not a NAME=value line/, () => session.create("x", draft("A=1\nfake-value\n", { kind: "env" }))],
      [/no NAME=value lines/, () => session.create("x", draft("# fake-value\n", { kind: "env" }))],
      [/already is a secret named/, () => session.create("wifi-guest", draft("fake-value"))],
      // Also when only the description changes: the stored value is checked.
      [/description looks like it contains a credential/, () => session.update(secret, draft(null, { description: PASSWORD }))],
    ];
    for (const [message, attempt] of attempts) {
      const error = await attempt().then(
        () => expect.unreachable(String(message)),
        (e: unknown) => String(e),
      );
      expect(error).toMatch(message);
      expect(error).not.toMatch(/fake-value|battery/);
    }
    expect(ops.filter((op) => op.includes("insert"))).toEqual([]);
  });

  it("edits metadata without touching the value, and replaces the value", async () => {
    const { session, get, ops } = await open();
    const first = await session.update(get("demo-db-password"), draft(null, { description: "New text" }));
    expect(first).toMatchObject({ description: "New text", kind: "value" });
    expect(ops).toEqual(["secrets:select", "secret_access_log:insert:update", "secrets:update"]);
    expect(await session.readForEdit(first)).toBe(PASSWORD);
    const second = await session.update(first, draft("X=1\n", { kind: "env" }));
    expect(second).toMatchObject({ kind: "env", env_names: ["X"] });
    expect(get("demo-db-password")).toEqual(second);
  });

  it("does not overwrite or delete a version saved elsewhere", async () => {
    const { session, client, get, ops } = await open();
    const stale = get("demo-db-password");
    await client.from("secrets").update({ description: "Changed by the CLI" }).eq("id", stale.id);
    for (const attempt of [() => session.update(stale, draft("mine-fake")), () => session.remove(stale), () => session.setAgentAccess(stale, true), () => session.readForEdit(stale)]) {
      await expect(attempt()).rejects.toThrow(SecretConflictError);
    }
    expect(ops.filter((op) => op !== "secrets:select")).toEqual([]);
    // The list now has the latest version.
    expect(get("demo-db-password").description).toBe("Changed by the CLI");
    expect(await session.readForEdit(get("demo-db-password"))).toBe(PASSWORD);
    // Turning access off must work whatever version is on screen.
    await expect(session.setAgentAccess(stale, false)).resolves.toMatchObject({ agent_access: false });

    await client.from("secrets").delete().eq("id", stale.id);
    await expect(session.update(stale, draft("mine-fake"))).rejects.toThrow(/deleted somewhere else/);
    expect(get("demo-db-password")).toBeUndefined();
  });

  it("notices a change made between its check and its write", async () => {
    const { session, client, get } = await open();
    const base = get("demo-db-password");
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce(async (...args) => {
      await client.from("secrets").update({ description: "In between" }).eq("id", base.id);
      return encrypt(...args);
    });
    await expect(session.update(base, draft("mine-fake"))).rejects.toThrow(SecretConflictError);
    expect(await session.readForEdit(get("demo-db-password"))).toBe(PASSWORD);
  });

  it("switches agent access and deletes, each with a log entry that outlives the secret", async () => {
    const { session, get, ops } = await open();
    const on = await session.setAgentAccess(get("wifi-guest"), true);
    expect(on.agent_access).toBe(true);
    const off = await session.setAgentAccess(on, false);
    await session.remove(off);
    expect(ops.filter((op) => !op.endsWith("select"))).toEqual([
      "secret_access_log:insert:allow",
      "secrets:update",
      "secret_access_log:insert:deny",
      "secrets:update",
      "secret_access_log:insert:delete",
      "secrets:delete",
    ]);
    expect(get("wifi-guest")).toBeUndefined();
    expect((await session.history(off.id)).map((row) => row.action)).toEqual(["delete", "deny", "allow", "create"]);
  });
});

describe("sharing rows with the CLI", () => {
  it("opens a secret and a vault made by `brain secret`", async () => {
    const { session, client } = setup();
    await client.from("secret_vaults").delete().eq("owner_id", MOCK_USER.id);
    await client.from("secret_vaults").insert(CLI.vault);
    await client.from("secrets").insert({ ...CLI.secret, env_names: [...CLI.secret.env_names] });
    await session.load();
    expect(session.getState().status).toBe("ready");
    const secret = session.getState().secrets!.find((s) => s.name === "cli-env")!;
    expect(await session.readForEdit(secret)).toBe(CLI.text);
  });

  it("writes rows that open with the raw key the CLI uses", async () => {
    const { session, client } = await open();
    const saved = await session.create("from-the-app", draft("fake пароль"));
    const { data } = await client.from("secrets").select("id, owner_id, ciphertext, nonce, crypto_version").eq("id", saved.id).single();
    expect(new TextDecoder().decode(await decryptSecret(MOCK_VAULT_KEY, data!.owner_id, data!.id, data!))).toBe("fake пароль");
  });

  it("refuses a row that was swapped or sealed with another key, without details", async () => {
    const { session, client, get } = await open();
    const { id } = get("wifi-guest");
    await client.from("secrets").update(await encryptSecret(new Uint8Array(32).fill(9), MOCK_USER.id, id, bytes("fake-value"))).eq("id", id);
    await expect(session.reveal(id)).rejects.toThrow(/^cannot decrypt this secret/);
    await client.from("secret_vaults").delete().eq("owner_id", MOCK_USER.id);
    await client.from("secret_vaults").insert({ ...(await createKeyCheck(MOCK_VAULT_KEY, MOCK_USER.id)), crypto_version: 2 });
    session.dispose();
    await session.load();
    expect(session.getState()).toMatchObject({ status: "unavailable", error: expect.stringMatching(/unsupported encryption version 2/i) });
  });
});

describe("helpers", () => {
  it("filters by metadata and project", async () => {
    const { session } = await open();
    const all = session.getState().secrets!;
    const names = (query: string, project?: string | null) => filterSecrets(all, query, project, (key) => (key === "inm1nd/cortex" ? "Cortex" : (key ?? "No project"))).map((s) => s.name);
    expect(names("")).toHaveLength(4);
    expect(names("API_KEY")).toEqual(["cortex-env"]);
    expect(names("cortex READ only")).toEqual(["demo-db-password"]);
    expect(names("", null)).toEqual(["wifi-guest"]);
    expect(names("deploy", "inm1nd/cortex")).toEqual([]);
    expect(names("battery")).toEqual([]);
  });

  it("keeps the line endings of an edited file", () => {
    expect(keepLineEndings("A=1\r\n# x\r\n", "A=2\n# x\n")).toBe("A=2\r\n# x\r\n");
    expect(keepLineEndings("A=1\n", "A=2\n")).toBe("A=2\n");
    expect(keepLineEndings("A=1\r\nB=1\n", "A=2\nB=1\n")).toBe("A=2\nB=1\n");
  });

  it("words errors for people", () => {
    expect(secretErrorText(new Error("TypeError: Failed to fetch"))).toMatch(/reach the server/);
    expect(secretErrorText(new Error("there already is a secret named “offline”"))).toBe("There already is a secret named “offline”");
  });
});
