// Client-side encryption for `secrets` (0011_secrets.sql). WebCrypto only, so the CLI and the Mac webview
// share it: AES-256-GCM, a fresh 96-bit nonce per write, and owner, row id and version authenticated as AAD.
import { parseEnvFile } from "./envFile.ts";
import type { SecretKind } from "./schemas.ts";

export const SECRET_CRYPTO_VERSION = 1;
export const VAULT_KEY_BYTES = 32;
/** Enough for any `.env` or key file; the ciphertext CHECK in 0011_secrets.sql leaves room for base64. */
export const MAX_SECRET_BYTES = 64 * 1024;

const NONCE_BYTES = 12;
/** Plaintext is padded to a multiple of this, so the stored size does not give away a password's length. */
const PAD_BLOCK = 256;
const CHECKSUM_BYTES = 3;

type Bytes = Uint8Array<ArrayBuffer>;

/** Never carries key or secret material; safe to print. */
export class SecretCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretCryptoError";
  }
}

/** A refusal or a user mistake; the message never holds a value. */
export class SecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretError";
  }
}

/** Raw bytes, or a key from `importVaultKey`, which nothing can read back. */
export type VaultKey = Uint8Array | CryptoKey;

/** The encrypted columns of a `secrets` row, base64. */
export interface SealedValue {
  ciphertext: string;
  nonce: string;
  crypto_version: number;
}

/** The encrypted columns of a `secret_vaults` row, base64. */
export interface VaultKeyCheck {
  key_check: string;
  nonce: string;
  crypto_version: number;
}

const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const fromBase64 = (text: string): Bytes => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** ISO/IEC 7816-4: 0x80, then zeros. */
function pad(data: Uint8Array): Bytes {
  const padded = new Uint8Array((Math.floor(data.length / PAD_BLOCK) + 1) * PAD_BLOCK);
  padded.set(data);
  padded[data.length] = 0x80;
  return padded;
}

/** `purpose` keeps the vault's key check and a secret from ever standing in for each other. */
const aad = (purpose: string, version: number, ids: readonly string[]) =>
  new TextEncoder().encode(JSON.stringify([purpose, version, ...ids.map((id) => id.toLowerCase())]));

/** A non-extractable copy of the vault key. The caller may wipe the bytes afterwards. */
export async function importVaultKey(vaultKey: Uint8Array): Promise<CryptoKey> {
  if (vaultKey.length !== VAULT_KEY_BYTES) throw new SecretCryptoError("the vault key is damaged");
  return crypto.subtle.importKey("raw", new Uint8Array(vaultKey), "AES-GCM", false, ["encrypt", "decrypt"]);
}

const cryptoKey = async (key: VaultKey) => (key instanceof Uint8Array ? importVaultKey(key) : key);

async function seal(vaultKey: VaultKey, purpose: string, ids: readonly string[], data: Uint8Array): Promise<SealedValue> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad(purpose, SECRET_CRYPTO_VERSION, ids) },
    await cryptoKey(vaultKey),
    pad(data),
  );
  return { ciphertext: toBase64(new Uint8Array(sealed)), nonce: toBase64(nonce), crypto_version: SECRET_CRYPTO_VERSION };
}

/** Null when authentication fails: wrong key, changed bytes, or a row that belongs elsewhere. */
async function open(vaultKey: VaultKey, purpose: string, ids: readonly string[], sealed: SealedValue): Promise<Bytes | null> {
  if (sealed.crypto_version !== SECRET_CRYPTO_VERSION) {
    throw new SecretCryptoError(`unsupported encryption version ${sealed.crypto_version}: update Cortex on this device`);
  }
  const key = await cryptoKey(vaultKey);
  let padded: Bytes;
  try {
    const additionalData = aad(purpose, sealed.crypto_version, ids);
    const iv = fromBase64(sealed.nonce);
    padded = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, fromBase64(sealed.ciphertext)));
  } catch {
    return null;
  }
  return padded.slice(0, padded.lastIndexOf(0x80));
}

const SECRET = "cortex-secret";
const KEY_CHECK = "cortex-vault-check";

export const generateVaultKey = (): Bytes => crypto.getRandomValues(new Uint8Array(VAULT_KEY_BYTES));

export async function encryptSecret(vaultKey: VaultKey, ownerId: string, secretId: string, data: Uint8Array): Promise<SealedValue> {
  if (data.length > MAX_SECRET_BYTES) throw new SecretCryptoError(`a secret can hold at most ${MAX_SECRET_BYTES} bytes`);
  return seal(vaultKey, SECRET, [ownerId, secretId], data);
}

export async function decryptSecret(vaultKey: VaultKey, ownerId: string, secretId: string, sealed: SealedValue): Promise<Bytes> {
  const data = await open(vaultKey, SECRET, [ownerId, secretId], sealed);
  if (!data) throw new SecretCryptoError("cannot decrypt this secret: wrong vault key, or the stored data was changed");
  return data;
}

export async function createKeyCheck(vaultKey: VaultKey, ownerId: string): Promise<VaultKeyCheck> {
  const { ciphertext, ...rest } = await seal(vaultKey, KEY_CHECK, [ownerId], new Uint8Array());
  return { key_check: ciphertext, ...rest };
}

/** Whether `vaultKey` is the key this vault was set up with. */
export async function matchesKeyCheck(vaultKey: VaultKey, ownerId: string, check: VaultKeyCheck): Promise<boolean> {
  return (await open(vaultKey, KEY_CHECK, [ownerId], { ...check, ciphertext: check.key_check })) !== null;
}

// ---------------------------------------------------------------------------
// Recovery code: vault key + checksum in Crockford base32, 14 groups of 4
// ---------------------------------------------------------------------------

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_CHARS = ((VAULT_KEY_BYTES + CHECKSUM_BYTES) * 8) / 5;

async function checksum(vaultKey: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(vaultKey))).subarray(0, CHECKSUM_BYTES);
}

export async function encodeRecoveryCode(vaultKey: Uint8Array): Promise<string> {
  const bits = Array.from([...vaultKey, ...(await checksum(vaultKey))], (b) => b.toString(2).padStart(8, "0")).join("");
  const chars = bits.match(/.{5}/g)?.map((group) => ALPHABET[parseInt(group, 2)]).join("") ?? "";
  return chars.match(/.{4}/g)?.join("-") ?? "";
}

/** Ignores case, spaces and dashes, and reads O as 0 and I/L as 1. */
export async function decodeRecoveryCode(code: string): Promise<Bytes> {
  const chars = code.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (chars.length !== CODE_CHARS) {
    throw new SecretCryptoError(`a recovery code has ${CODE_CHARS} letters and digits, this one has ${chars.length}`);
  }
  const values = Array.from(chars, (char) => ALPHABET.indexOf(char));
  if (values.includes(-1)) throw new SecretCryptoError("the recovery code contains a character it never uses");
  const bits = values.map((value) => value.toString(2).padStart(5, "0")).join("");
  const bytes = Uint8Array.from(bits.match(/.{8}/g) ?? [], (byte) => parseInt(byte, 2));
  const key = bytes.slice(0, VAULT_KEY_BYTES);
  const expected = await checksum(key);
  if (!expected.every((byte, i) => byte === bytes[VAULT_KEY_BYTES + i])) {
    throw new SecretCryptoError("the recovery code has a typo: its checksum does not match");
  }
  return key;
}

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

/** Follows scripts/security-scan.mjs and supabase/functions/_shared/security.ts, plus long random-looking runs. */
const CREDENTIAL_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /[?&](?:key|api_key|apikey|token|access_token|secret)=[^&\s"']+/i,
  /\/\/[^\s/:@]*:[^\s/@]+@/,
  /\b(?:password|passwd|pwd|passphrase|secret|token|api[_ -]?key)\s*[:=]\s*\S/i,
  /(?=[A-Za-z0-9+=]*[A-Za-z])(?=[A-Za-z0-9+=]*[0-9])[A-Za-z0-9+=]{24,}/,
];

/** Whether text meant as metadata (stored unencrypted) looks like it holds a credential. */
export const looksLikeCredential = (text: string) => CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text));

export const SECRET_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SECRET_NAME_CHARS = 80;
export const MAX_SECRET_DESCRIPTION_CHARS = 200;

export const SECRET_NAME_RULE = `a secret name is at most ${MAX_SECRET_NAME_CHARS} lowercase letters, digits and dashes, like prod-db-password`;

export interface SecretMetadata {
  name: string;
  kind: SecretKind;
  data: Uint8Array;
  description?: string | undefined;
  filename?: string | undefined;
}

/** Metadata is stored unencrypted: nothing in it may be, or contain, a credential. */
export function checkSecretMetadata({ name, kind, data, description = "", filename = "" }: SecretMetadata): void {
  if (!SECRET_NAME_PATTERN.test(name) || name.length > MAX_SECRET_NAME_CHARS) throw new SecretError(SECRET_NAME_RULE);
  if (description.length > MAX_SECRET_DESCRIPTION_CHARS) {
    throw new SecretError(`the description is longer than ${MAX_SECRET_DESCRIPTION_CHARS} characters`);
  }
  const value = kind === "value" ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(data) : "";
  for (const [field, text] of Object.entries({ name, description, "file name": filename })) {
    // Control characters (category Cc).
    if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) throw new SecretError(`the ${field} contains control characters`);
    if (looksLikeCredential(text) || (value.length >= 4 && text.includes(value))) {
      throw new SecretError(`the ${field} looks like it contains a credential; names, descriptions and file names are stored unencrypted`);
    }
  }
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

export function decodeSecretText(data: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw new SecretError("not UTF-8 text");
  }
}

/** Variables of an `env` secret. */
export function secretEnvVars(data: Uint8Array): Map<string, string> {
  const vars = parseEnvFile(decodeSecretText(data));
  if (vars.size === 0) throw new SecretError("no NAME=value lines found");
  if ([...vars.keys()].some((name) => name.length > 100 || looksLikeCredential(name))) {
    throw new SecretError("a variable name looks like it contains a credential; variable names are stored unencrypted");
  }
  return vars;
}

/** `env` for `.env`, `.env.local`, `prod.env`; any other file is kept as it is. */
export const secretFileKind = (filename: string): SecretKind => (/^\.env(?:\.|$)|\.env$/i.test(filename) ? "env" : "file");

/** A single value without the newline that editors and `echo` add. */
export function trimFinalNewline(data: Uint8Array): Uint8Array {
  const end = data.at(-1) !== 0x0a ? data.length : data.at(-2) === 0x0d ? data.length - 2 : data.length - 1;
  return data.subarray(0, end);
}
