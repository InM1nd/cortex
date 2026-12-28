import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import {
  createKeyCheck,
  decodeRecoveryCode,
  decryptSecret,
  encodeRecoveryCode,
  encryptSecret,
  generateVaultKey,
  looksLikeCredential,
  matchesKeyCheck,
  MAX_SECRET_DESCRIPTION_CHARS,
  MAX_SECRET_NAME_CHARS,
  parseEnvFile,
  SECRET_NAME_PATTERN,
  type SecretAction,
  type SecretKind,
} from "@cortex/core";
import type { VaultKeyStore } from "./secretStore.ts";
import { ConflictError, type SecretMeta, type SecretRow, type SecretRows } from "./store.ts";

/** A refusal or a user mistake; the message never holds a value. */
export class SecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretError";
  }
}

export interface SecretContext {
  store: SecretRows;
  keys: VaultKeyStore;
  /** A person at a terminal. Anyone else needs the secret's `agent_access`. */
  interactive: boolean;
  /** Who is asking, for the access log. */
  client: string;
}

/**
 * Set by coding agents, some of which run commands in a pseudo-terminal that looks like a person.
 * Tandem gives T3CODE_THREAD_ID to every agent it starts, whatever the provider.
 */
const AGENT_VARS = ["AI_AGENT", "ANTIGRAVITY_CONVERSATION_ID", "CLAUDECODE", "CODEX_CI", "CODEX_SANDBOX", "CODEX_THREAD_ID", "CURSOR_AGENT", "GEMINI_CLI", "OPENCODE", "T3CODE_THREAD_ID"];

export function isInteractive(
  env: NodeJS.ProcessEnv = process.env,
  terminals: readonly { isTTY?: boolean }[] = [process.stdin, process.stdout],
): boolean {
  return terminals.every((stream) => stream.isTTY) && !AGENT_VARS.some((name) => env[name]);
}

export const clientLabel = (surface: string) => `${surface}@${hostname()}`.slice(0, 100);

// ---------------------------------------------------------------------------
// Vault key
// ---------------------------------------------------------------------------

const NO_VAULT = "Cortex Secrets is not set up: ask the user to run `brain secret init` in a terminal";

/** This device's vault key, checked against the server's vault. */
async function requireKey({ store, keys }: SecretContext): Promise<Uint8Array> {
  const [vault, key] = await Promise.all([store.getVault(), keys.read()]);
  if (!vault) throw new SecretError(NO_VAULT);
  if (!key) throw new SecretError("secrets are locked on this device: ask the user to run `brain secret unlock` in a terminal");
  if (!(await matchesKeyCheck(key, store.userId, vault))) throw wrongLocalKey(keys);
  return key;
}

const wrongLocalKey = (keys: VaultKeyStore) =>
  new SecretError(`this device holds a key for a different vault (${keys.location}); it was left alone. Move it away, then run \`brain secret unlock\``);

/** Sets up the vault and returns its recovery code. Never replaces a vault or a key. */
export async function initVault({ store, keys }: SecretContext): Promise<string> {
  const exists = "this account already has a vault: run `brain secret unlock` here, or `brain secret recovery` on an unlocked device";
  if (await store.getVault()) throw new SecretError(exists);
  // Stored before the vault row exists, so a crash in between cannot leave a vault that nobody has the key to.
  // A key left by such a crash is used again.
  const previous = await keys.read();
  const key = previous ?? generateVaultKey();
  if (!previous) await keys.create(key);
  try {
    await store.createVault(await createKeyCheck(key, store.userId));
  } catch (error) {
    // Another device was first. After any other error the row may exist after all, so the key stays.
    if (!(error instanceof ConflictError)) throw error;
    const vault = await store.getVault();
    if (!vault || !(await matchesKeyCheck(key, store.userId, vault))) {
      if (!previous) await keys.delete();
      throw new SecretError(exists);
    }
  }
  return encodeRecoveryCode(key);
}

/** Returns false when this device was already unlocked. */
export async function unlockVault({ store, keys }: SecretContext, recoveryCode: () => Promise<string>): Promise<boolean> {
  const [vault, current] = await Promise.all([store.getVault(), keys.read()]);
  if (!vault) throw new SecretError(NO_VAULT);
  if (current) {
    if (await matchesKeyCheck(current, store.userId, vault)) return false;
    throw wrongLocalKey(keys);
  }
  const key = await decodeRecoveryCode(await recoveryCode());
  if (!(await matchesKeyCheck(key, store.userId, vault))) throw new SecretError("this recovery code belongs to another vault");
  await keys.create(key);
  return true;
}

export async function showRecoveryCode(ctx: SecretContext): Promise<string> {
  return encodeRecoveryCode(await requireKey(ctx));
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

async function findSecret({ store }: SecretContext, name: string): Promise<SecretRow> {
  // An invalid name may be a pasted value: do not repeat it.
  if (!SECRET_NAME_PATTERN.test(name) || looksLikeCredential(name)) throw new SecretError(NAME_RULE);
  const secret = await store.getSecret(name);
  if (!secret) throw new SecretError(`no secret named "${name}": see \`brain secret list\``);
  return secret;
}

function requireAccess(ctx: SecretContext, secret: SecretMeta): void {
  if (ctx.interactive || secret.agent_access) return;
  throw new SecretError(
    `agent access to "${secret.name}" is off: ask the user to run \`brain secret allow ${secret.name}\` in their own terminal`,
  );
}

/** Logged before the action, so a value is never released without a trace; a failed action can leave a row too. */
const log = ({ store, client }: SecretContext, secret: Pick<SecretMeta, "id" | "name">, action: SecretAction) =>
  store.logSecret({ secret_id: secret.id, secret_name: secret.name, action, client });

export interface OpenedSecret {
  meta: SecretMeta;
  data: Uint8Array;
}

/** `check` runs before anything is logged or decrypted. */
export async function openSecret(
  ctx: SecretContext,
  name: string,
  action: "run" | "write" | "show",
  check?: (meta: SecretMeta) => void,
): Promise<OpenedSecret> {
  const secret = await findSecret(ctx, name);
  requireAccess(ctx, secret);
  check?.(secret);
  const key = await requireKey(ctx);
  await log(ctx, secret, action);
  const { ciphertext, nonce, crypto_version, ...meta } = secret;
  return { meta, data: await decryptSecret(key, ctx.store.userId, secret.id, { ciphertext, nonce, crypto_version }) };
}

const NAME_RULE = `a secret name is at most ${MAX_SECRET_NAME_CHARS} lowercase letters, digits and dashes, like prod-db-password`;

export interface SecretInput {
  name: string;
  kind: SecretKind;
  data: Uint8Array;
  /** Omitted: kept on update. */
  description?: string | undefined;
  /** Undefined keeps the stored project. Called only once the name is known to be a name, not a pasted value. */
  projectKey?: (exists: boolean) => Promise<string | null | undefined>;
  filename?: string | undefined;
}

/** Metadata is stored unencrypted: nothing in it may be, or contain, a credential. */
function checkMetadata({ name, kind, data, description = "", filename = "" }: SecretInput): void {
  if (!SECRET_NAME_PATTERN.test(name) || name.length > MAX_SECRET_NAME_CHARS) throw new SecretError(NAME_RULE);
  if (description.length > MAX_SECRET_DESCRIPTION_CHARS) {
    throw new SecretError(`the description is longer than ${MAX_SECRET_DESCRIPTION_CHARS} characters`);
  }
  const value = kind === "value" ? Buffer.from(data).toString("utf8") : "";
  for (const [field, text] of Object.entries({ name, description, "file name": filename })) {
    if (/\p{Cc}/u.test(text)) throw new SecretError(`the ${field} contains control characters`);
    if (looksLikeCredential(text) || (value.length >= 4 && text.includes(value))) {
      throw new SecretError(`the ${field} looks like it contains a credential; names, descriptions and file names are stored unencrypted`);
    }
  }
}

export const decodeText = (data: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw new SecretError("not UTF-8 text");
  }
};

/** Variables of an `env` secret. */
export function envVars(data: Uint8Array): Map<string, string> {
  const vars = parseEnvFile(decodeText(data));
  if (vars.size === 0) throw new SecretError("no NAME=value lines found");
  if ([...vars.keys()].some((name) => name.length > 100 || looksLikeCredential(name))) {
    throw new SecretError("a variable name looks like it contains a credential; variable names are stored unencrypted");
  }
  return vars;
}

export interface SavedSecret {
  created: boolean;
  envNames: string[];
  agentAccess: boolean;
}

/**
 * Creates a secret with agent access off, or replaces one the caller may use. `confirmReplace` asks the person
 * at the terminal; without it an existing secret needs `agent_access`.
 */
export async function saveSecret(ctx: SecretContext, input: SecretInput, confirmReplace?: () => Promise<void>): Promise<SavedSecret> {
  checkMetadata(input);
  if (input.data.length === 0) throw new SecretError("the value is empty");
  const envNames = input.kind === "env" ? [...envVars(input.data).keys()] : [];
  const { store } = ctx;
  const existing = await store.getSecret(input.name);
  if (existing) {
    requireAccess(ctx, existing);
    if (ctx.interactive) await confirmReplace?.();
  }
  const projectKey = await input.projectKey?.(existing !== null);
  const key = await requireKey(ctx);
  const id = existing?.id ?? randomUUID();
  const row = {
    kind: input.kind,
    env_names: envNames,
    filename: input.filename ?? null,
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(projectKey === undefined ? {} : { project_key: projectKey }),
    ...(await encryptSecret(key, store.userId, id, input.data)),
  };
  await log(ctx, { id, name: input.name }, existing ? "update" : "create");
  if (existing) {
    // Access may have been taken away since it was read.
    if (!(await store.updateSecret(id, row, !ctx.interactive))) throw new SecretError(`"${input.name}" was changed meanwhile, nothing was saved`);
  } else {
    try {
      await store.insertSecret({ id, name: input.name, ...row });
    } catch (error) {
      if (error instanceof ConflictError) throw new SecretError(`"${input.name}" was created meanwhile, nothing was saved`);
      throw error;
    }
  }
  return { created: !existing, envNames, agentAccess: existing?.agent_access ?? false };
}

/** `confirm` gets the secret's metadata to show; only turning access on needs it. */
export async function setAgentAccess(
  ctx: SecretContext,
  name: string,
  access: boolean,
  confirm?: (secret: SecretMeta) => Promise<void>,
): Promise<void> {
  if (access && !ctx.interactive) throw needsPerson("allow");
  const secret = await findSecret(ctx, name);
  await confirm?.(secret);
  await log(ctx, secret, access ? "allow" : "deny");
  await ctx.store.updateSecret(secret.id, { agent_access: access });
}

export async function removeSecret(ctx: SecretContext, name: string, confirm: () => Promise<void>): Promise<void> {
  if (!ctx.interactive) throw needsPerson("rm");
  const secret = await findSecret(ctx, name);
  await confirm();
  await log(ctx, secret, "delete");
  await ctx.store.deleteSecret(secret.id);
}

export const needsPerson = (command: string) =>
  new SecretError(`\`brain secret ${command}\` works only for a person in an interactive terminal: ask the user to run it in a terminal outside the coding agent`);

export function formatSecret(secret: SecretMeta): string {
  return [
    secret.name,
    secret.kind,
    secret.project_key ?? "no project",
    `agent access ${secret.agent_access ? "on" : "off"}`,
    ...(secret.filename ? [secret.filename] : []),
    ...(secret.env_names.length > 0 ? [secret.env_names.join(", ")] : []),
  ].join(" · ") + (secret.description ? ` — ${secret.description}` : "");
}

export const savedLine = (name: string, { created, envNames, agentAccess }: SavedSecret) =>
  `${created ? "saved" : "updated"} secret ${name}${envNames.length > 0 ? ` (${envNames.join(", ")})` : ""}; agent access ${
    agentAccess ? "on" : `off, the user turns it on with \`brain secret allow ${name}\``
  }`;

export const writtenLine = (path: string, { env_names }: SecretMeta) =>
  `wrote ${path} (0600)${env_names.length > 0 ? `: ${env_names.join(", ")}` : ""}`;

/** A single value without the newline that editors and `echo` add. */
export const trimNewline = (data: Uint8Array): Uint8Array => {
  const end = data.at(-1) !== 0x0a ? data.length : data.at(-2) === 0x0d ? data.length - 2 : data.length - 1;
  return data.subarray(0, end);
};
