import { describe, expect, it } from "vitest";
import {
  checkSecretMetadata,
  createKeyCheck,
  decodeRecoveryCode,
  decryptSecret,
  encodeRecoveryCode,
  encryptSecret,
  generateVaultKey,
  importVaultKey,
  looksLikeCredential,
  matchesKeyCheck,
  MAX_SECRET_BYTES,
  SecretCryptoError,
  secretFileKind,
  trimFinalNewline,
  type SealedValue,
} from "./secrets.ts";

const OWNER = "a0000000-0000-4000-8000-00000000000a";
const OTHER_OWNER = "b0000000-0000-4000-8000-00000000000b";
const ID = "c0000000-0000-4000-8000-000000000001";
const OTHER_ID = "c0000000-0000-4000-8000-000000000002";
const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

/** The same base64 text with one bit of its first byte flipped. */
const flip = (base64: string) => btoa(String.fromCharCode(atob(base64).charCodeAt(0) ^ 1) + atob(base64).slice(1));

describe("encryptSecret", () => {
  const key = generateVaultKey();

  it("round-trips text, binary, empty and maximum-size data", async () => {
    const binary = Uint8Array.from({ length: 1024 }, (_, i) => i % 256);
    for (const data of [bytes("пароль 🔑"), binary, new Uint8Array(), new Uint8Array([0x80, 0, 0]), new Uint8Array(MAX_SECRET_BYTES)]) {
      expect(await decryptSecret(key, OWNER, ID, await encryptSecret(key, OWNER, ID, data))).toEqual(data);
    }
    await expect(encryptSecret(key, OWNER, ID, new Uint8Array(MAX_SECRET_BYTES + 1))).rejects.toThrow(/at most/);
  });

  it("uses a new nonce per write and hides the length of short values", async () => {
    const sealed = await Promise.all(["a", "a", "a much longer passphrase"].map((v) => encryptSecret(key, OWNER, ID, bytes(v))));
    expect(new Set(sealed.map((s) => s.nonce)).size).toBe(3);
    expect(new Set(sealed.map((s) => s.ciphertext)).size).toBe(3);
    expect(new Set(sealed.map((s) => s.ciphertext.length)).size).toBe(1);
    expect(atob(sealed[0]!.nonce)).toHaveLength(12);
  });

  it("fails without content on a wrong key, changed bytes and rows swapped between ids or owners", async () => {
    const sealed = await encryptSecret(key, OWNER, ID, bytes("fake-secret-value"));
    const attempts: [string, Uint8Array, string, string, SealedValue][] = [
      ["wrong key", generateVaultKey(), OWNER, ID, sealed],
      ["ciphertext", key, OWNER, ID, { ...sealed, ciphertext: flip(sealed.ciphertext) }],
      ["nonce", key, OWNER, ID, { ...sealed, nonce: flip(sealed.nonce) }],
      ["not base64", key, OWNER, ID, { ...sealed, ciphertext: "***" }],
      ["other row", key, OWNER, OTHER_ID, sealed],
      ["other owner", key, OTHER_OWNER, ID, sealed],
    ];
    for (const [label, k, owner, id, value] of attempts) {
      const error = await decryptSecret(k, owner, id, value).catch((e: unknown) => e);
      expect(error, label).toBeInstanceOf(SecretCryptoError);
      expect(String(error), label).not.toContain("fake-secret-value");
    }
    await expect(decryptSecret(key, OWNER, ID, { ...sealed, crypto_version: 2 })).rejects.toThrow(/unsupported encryption version 2/);
    await expect(decryptSecret(key.slice(1), OWNER, ID, sealed)).rejects.toThrow(/damaged/);
  });

  it("the key check accepts only this vault's key and owner, and never passes for a secret", async () => {
    const check = await createKeyCheck(key, OWNER);
    expect(await matchesKeyCheck(key, OWNER, check)).toBe(true);
    expect(await matchesKeyCheck(generateVaultKey(), OWNER, check)).toBe(false);
    expect(await matchesKeyCheck(key, OTHER_OWNER, check)).toBe(false);
    await expect(decryptSecret(key, OWNER, ID, { ...check, ciphertext: check.key_check })).rejects.toThrow(SecretCryptoError);
  });
});

describe("recovery code", () => {
  it("round-trips, also when typed in lower case, without dashes or with look-alike letters", async () => {
    for (const key of [generateVaultKey(), new Uint8Array(32), new Uint8Array(32).fill(255)]) {
      const code = await encodeRecoveryCode(key);
      expect(code).toMatch(/^(?:[0-9A-HJKMNP-TV-Z]{4}-){13}[0-9A-HJKMNP-TV-Z]{4}$/);
      expect(await decodeRecoveryCode(code)).toEqual(key);
      expect(await decodeRecoveryCode(` ${code.toLowerCase().replace(/-/g, " ").replace(/0/g, "o").replace(/1/g, "l")}\n`)).toEqual(key);
    }
  });

  it("rejects every single-character typo, swapped neighbours, wrong lengths and foreign characters", async () => {
    const code = await encodeRecoveryCode(Uint8Array.from({ length: 32 }, (_, i) => i * 7));
    for (let i = 0; i < code.length; i++) {
      if (code[i] === "-") continue;
      const typo = code.slice(0, i) + (code[i] === "7" ? "8" : "7") + code.slice(i + 1);
      await expect(decodeRecoveryCode(typo), typo).rejects.toThrow(/typo/);
    }
    const chars = code.replace(/-/g, "");
    const swap = [...chars].findIndex((char, i) => i > 0 && char !== chars[i - 1]);
    await expect(decodeRecoveryCode(chars.slice(0, swap - 1) + chars[swap]! + chars[swap - 1]! + chars.slice(swap + 1))).rejects.toThrow(/typo/);
    await expect(decodeRecoveryCode(chars.slice(1))).rejects.toThrow(/has 56 letters and digits, this one has 55/);
    await expect(decodeRecoveryCode(`U${chars.slice(1)}`)).rejects.toThrow(/never uses/);
  });
});

describe("looksLikeCredential", () => {
  it("flags credentials and leaves descriptions alone", () => {
    const x = "x".repeat(40);
    for (const bad of [
      `sk-ant-${x}`,
      `sk-proj-${x}`,
      `AIza${x}`,
      `ghp_${x}`,
      `xoxb-${x}`,
      `AKIA${"A1".repeat(8)}`,
      "postgres://app:hunter2@db/app",
      "password: hunter2",
      "https://api.test/?token=hunter2",
      "9f86d081884c7d659a2feaa0c55ad015",
    ]) {
      expect(looksLikeCredential(bad), bad).toBe(true);
    }
    for (const good of [
      "prod-db-password",
      "Stripe test key for the checkout service",
      "Password of the staging database, rotate in 2027-01",
      "See https://github.com/me/app/issues/12",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "c0000000-0000-4000-8000-000000000001",
    ]) {
      expect(looksLikeCredential(good), good).toBe(false);
    }
  });
});

describe("importVaultKey", () => {
  it("gives a key that cannot be read back and works like the raw bytes", async () => {
    const raw = generateVaultKey();
    const key = await importVaultKey(raw);
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
    // Either form opens what the other sealed: the CLI uses bytes, the Mac app the imported key.
    expect(text(await decryptSecret(key, OWNER, ID, await encryptSecret(raw, OWNER, ID, bytes("fake"))))).toBe("fake");
    expect(text(await decryptSecret(raw, OWNER, ID, await encryptSecret(key, OWNER, ID, bytes("fake"))))).toBe("fake");
    expect(await matchesKeyCheck(key, OWNER, await createKeyCheck(raw, OWNER))).toBe(true);
    expect(await matchesKeyCheck(await importVaultKey(generateVaultKey()), OWNER, await createKeyCheck(raw, OWNER))).toBe(false);
    await expect(importVaultKey(new Uint8Array(31))).rejects.toThrow(/damaged/);
  });
});

describe("checkSecretMetadata", () => {
  const check = (over: Partial<Parameters<typeof checkSecretMetadata>[0]>) => () =>
    checkSecretMetadata({ name: "pw", kind: "value", data: bytes("correct-horse"), ...over });

  it("refuses bad names, control characters, credentials and the value itself, without repeating them", () => {
    expect(check({ description: "Fake database", filename: "a.txt" })).not.toThrow();
    expect(check({ name: "My Password" })).toThrow(/lowercase/);
    expect(check({ description: "a\u0085b" })).toThrow(/control characters/);
    expect(check({ description: "x".repeat(201) })).toThrow(/longer than 200/);
    for (const field of ["description", "filename"]) {
      expect(check({ [field]: "it is correct-horse" }), field).toThrow(/looks like it contains a credential; (?!.*horse)/);
    }
  });
});

describe("files", () => {
  it("tells .env files apart and drops only the final newline", () => {
    expect([".env", ".env.local", "prod.env", ".envrc", "id_test"].map(secretFileKind)).toEqual(["env", "env", "env", "file", "file"]);
    expect(["a\n", "a\r\n", "a\n\n", "a", ""].map((value) => text(trimFinalNewline(bytes(value))))).toEqual(["a", "a", "a\n", "a", ""]);
  });
});
