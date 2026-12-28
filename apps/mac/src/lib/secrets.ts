// Cortex Secrets in the Mac app: the same rows, encryption and access log as `brain secret` (packages/brain/src/secrets.ts).
// Plaintext and the vault key live in memory only: never pass them to storage, drafts, the outbox or the console.
import {
  checkSecretMetadata,
  decodeRecoveryCode,
  decodeSecretText,
  decryptSecret,
  encryptSecret,
  importVaultKey,
  matchesKeyCheck,
  SecretError,
  secretEnvVars,
  type SecretAction,
  type SecretKind,
  type Tables,
  type VaultKeyCheck,
} from "@cortex/core";
import { errorMessage } from "./outbox.ts";
import type { CortexClient } from "./supabase.ts";
import type { SecretDevice } from "./vaultKey.ts";

export type SecretMeta = Pick<
  Tables<"secrets">,
  "id" | "name" | "project_key" | "kind" | "description" | "filename" | "env_names" | "agent_access" | "updated_at"
>;
type SecretRow = SecretMeta & Pick<Tables<"secrets">, "ciphertext" | "nonce" | "crypto_version">;
export type SecretLogRow = Pick<Tables<"secret_access_log">, "id" | "action" | "client" | "created_at">;

const META_COLUMNS = "id, name, project_key, kind, description, filename, env_names, agent_access, updated_at";
const ROW_COLUMNS = `${META_COLUMNS}, ciphertext, nonce, crypto_version` as const;
/** Who asked, in the access log; the CLI writes `cli@<host>`. */
const LOG_CLIENT = "mac-app";
const LOG_LIMIT = 50;
/** shortcut: one PostgREST page, page through it if someone ever has more secrets than that. */
const LIST_LIMIT = 1000;
export const REVEAL_SECONDS = 30;

type Result<T> = { data: T | null; error: { message: string; code?: string } | null };

function must<T>({ data, error }: Result<T>): T {
  if (error) throw new Error(error.message);
  if (data === null) throw new Error("empty server response");
  return data;
}

/** Keeps the ciphertext out of the state. */
function toMeta({ id, name, project_key, kind, description, filename, env_names, agent_access, updated_at }: SecretMeta): SecretMeta {
  return { id, name, project_key, kind, description, filename, env_names, agent_access, updated_at };
}

/** The secret was saved or deleted elsewhere since it was loaded; nothing was changed. */
export class SecretConflictError extends SecretError {
  constructor(readonly deleted: boolean) {
    super(deleted ? "This secret was deleted somewhere else. Nothing was saved." : "This secret was changed somewhere else since you opened it. Nothing was saved.");
    this.name = "SecretConflictError";
  }
}

export function secretErrorText(error: unknown): string {
  const text = errorMessage(error);
  // How WebKit and Chromium word a request that never reached the server.
  if (/\b(?:load failed|failed to fetch|networkerror|network connection was lost|connection appears to be offline)\b/i.test(text)) {
    return "Can’t reach the server. Secrets aren’t stored on this Mac, so they need a connection.";
  }
  return text.startsWith("macOS") ? text : text.charAt(0).toUpperCase() + text.slice(1);
}

/** Metadata only, on this Mac: neither the words nor any value leave the app. `project` undefined = all, null = none. */
export function filterSecrets(secrets: readonly SecretMeta[], query: string, project: string | null | undefined, projectName: (key: string | null) => string): SecretMeta[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return secrets.filter((s) => {
    if (project !== undefined && s.project_key !== project) return false;
    const text = [s.name, s.description, s.kind, s.filename ?? "", projectName(s.project_key), ...s.env_names].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** A textarea turns CRLF into LF; gives a file that used CRLF its line endings back. */
export function keepLineEndings(original: string, edited: string): string {
  return /\r\n/.test(original) && !/(?<!\r)\n/.test(original) ? edited.replace(/\r?\n/g, "\r\n") : edited;
}

/** What the add and edit forms save. */
export interface SecretDraft {
  kind: SecretKind;
  description: string;
  project_key: string | null;
  filename: string | null;
  /** null keeps the stored value, and with it the kind and file name. */
  data: Uint8Array | null;
}

export type VaultStatus =
  | "loading"
  /** No vault yet: `brain secret init`. */
  | "setup"
  /** No key on this Mac: recovery code. */
  | "locked"
  | "wrongKey"
  | "ready"
  /** Server or Keychain trouble, see `error`. */
  | "unavailable";

export interface SecretsState {
  status: VaultStatus;
  error: string | null;
  /** null until the first load. Metadata is readable without the vault key. */
  secrets: SecretMeta[] | null;
  /** At most one value is in the clear at a time. `variable` names one line of an env secret. */
  revealed: { id: string; variable: string | null; text: string } | null;
  /** Grows with every access-log entry written here, to reload the log on screen. */
  logged: number;
}

const INITIAL: SecretsState = { status: "loading", error: null, secrets: null, revealed: null, logged: 0 };

/**
 * One visit to the Secrets view by one user. `dispose` (leaving the view, signing out, another account) drops the key
 * and anything revealed, and makes calls still under way end without a value.
 */
export class SecretsSession {
  private state = INITIAL;
  private readonly listeners = new Set<() => void>();
  private key: CryptoKey | null = null;
  /** Changes on dispose. */
  private life = 0;
  /** Changes on hide: a value that arrives after it is dropped. */
  private turn = 0;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  private loading: Promise<void> | null = null;
  /** The Keychain failed or the person refused its prompt. */
  private keychainRefused = false;
  private readonly client: CortexClient;
  private readonly userId: string;
  private readonly device: SecretDevice;
  private readonly revealMs: number;

  constructor(client: CortexClient, userId: string, device: SecretDevice, revealMs = REVEAL_SECONDS * 1000) {
    this.client = client;
    this.userId = userId;
    this.device = device;
    this.revealMs = revealMs;
  }

  readonly getState = (): SecretsState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(patch: Partial<SecretsState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  dispose(): void {
    this.life += 1;
    this.hide();
    this.key = null;
    this.loading = null;
    this.set(INITIAL);
  }

  // -------------------------------------------------------------------------
  // Vault
  // -------------------------------------------------------------------------

  /** One at a time: reading the Keychain can make macOS ask for a password, and a second prompt must not follow. */
  load(): Promise<void> {
    if (this.loading) return this.loading;
    const loading = this.fetchAll(this.life).finally(() => {
      if (this.loading === loading) this.loading = null;
    });
    this.loading = loading;
    return loading;
  }

  /** On focus and reconnect. Leaves a refused Keychain alone: its prompt takes the focus and would come back forever. */
  async refresh(): Promise<void> {
    if (!this.keychainRefused) await this.load();
  }

  private async fetchAll(life: number): Promise<void> {
    try {
      const [vault, secrets] = await Promise.all([
        this.fetchVault(),
        this.client.from("secrets").select(META_COLUMNS).order("name").limit(LIST_LIMIT).then((r) => must<SecretMeta[]>(r)),
      ]);
      if (life !== this.life) return;
      this.set({ secrets: secrets.map(toMeta), error: null });
      const status = this.key ? "ready" : await this.openVault(vault, life);
      if (life === this.life) this.set({ status });
    } catch (error) {
      // Values need the server anyway, so an unlocked vault stays unlocked.
      if (life === this.life) this.set({ status: this.key ? "ready" : "unavailable", error: secretErrorText(error) });
    }
  }

  private async fetchVault(): Promise<VaultKeyCheck | null> {
    return must<VaultKeyCheck[]>(await this.client.from("secret_vaults").select("key_check, nonce, crypto_version").limit(1))[0] ?? null;
  }

  private async openVault(vault: VaultKeyCheck | null, life: number): Promise<VaultStatus> {
    if (!vault) return "setup";
    this.keychainRefused = true;
    const bytes = await this.device.readKey(this.userId);
    this.keychainRefused = false;
    if (!bytes) return "locked";
    return (await this.adopt(bytes, vault, life)) ? "ready" : "wrongKey";
  }

  /** Keeps the key, as one that cannot be read back, if it is the one the vault was made with. */
  private async adopt(bytes: Uint8Array, vault: VaultKeyCheck, life: number, store?: () => Promise<void>): Promise<boolean> {
    try {
      const key = await importVaultKey(bytes);
      if (!(await matchesKeyCheck(key, this.userId, vault))) return false;
      await store?.();
      if (life === this.life) this.key = key;
      return true;
    } finally {
      bytes.fill(0);
    }
  }

  /** Puts the vault key back on this Mac. Never makes a vault, and never replaces a key. */
  async unlock(recoveryCode: string): Promise<void> {
    const life = this.life;
    const bytes = await decodeRecoveryCode(recoveryCode);
    const vault = await this.fetchVault();
    if (!vault) throw new SecretError("this account has no vault yet");
    if (!(await this.adopt(bytes, vault, life, () => this.device.createKey(this.userId, bytes)))) {
      throw new SecretError("this recovery code belongs to another vault");
    }
    if (life === this.life) this.set({ status: "ready", error: null });
  }

  private requireKey(): CryptoKey {
    if (!this.key) throw new SecretError("secrets are locked on this Mac");
    return this.key;
  }

  // -------------------------------------------------------------------------
  // Values
  // -------------------------------------------------------------------------

  hide(): void {
    this.turn += 1;
    clearTimeout(this.hideTimer);
    if (this.state.revealed) this.set({ revealed: null });
  }

  /** Shows a value, or one variable of an env secret, for a short time. False when it was hidden before it arrived. */
  async reveal(id: string, variable: string | null = null): Promise<boolean> {
    this.hide();
    const turn = this.turn;
    const { text } = await this.read(id, variable);
    if (turn !== this.turn) return false;
    this.set({ revealed: { id, variable, text } });
    this.hideTimer = setTimeout(() => this.hide(), this.revealMs);
    return true;
  }

  async copy(id: string, variable: string | null = null): Promise<void> {
    const life = this.life;
    const { text } = await this.read(id, variable);
    if (life === this.life) await this.device.copy(text);
  }

  /** The whole text for the edit form; null when it was hidden before it arrived. */
  async readForEdit(base: SecretMeta): Promise<string | null> {
    this.hide();
    const turn = this.turn;
    const { text } = await this.read(base.id, null, base);
    return turn === this.turn ? text : null;
  }

  /** Always from the server and always logged first: a failed log entry means no value. */
  private async read(id: string, variable: string | null, base?: SecretMeta): Promise<{ text: string }> {
    const key = this.requireKey();
    const row = await this.fetchRow(id);
    if (!row || (base && row.updated_at !== base.updated_at)) throw this.conflict(id, row);
    await this.log(row, "show");
    const data = await decryptSecret(key, this.userId, row.id, row);
    try {
      this.put(row);
      if (variable === null) {
        try {
          return { text: decodeSecretText(data) };
        } catch {
          throw new SecretError("this file isn’t text, so it can’t be shown or copied here. `brain secret write` saves it to disk");
        }
      }
      const text = secretEnvVars(data).get(variable);
      if (text === undefined) throw new SecretError(`this secret no longer has a variable ${variable}`);
      return { text };
    } finally {
      data.fill(0);
    }
  }

  // -------------------------------------------------------------------------
  // Changes
  // -------------------------------------------------------------------------

  /** Agent access is off for every new secret; the server refuses anything else. */
  async create(name: string, draft: SecretDraft & { data: Uint8Array }): Promise<SecretMeta> {
    const key = this.requireKey();
    const env_names = checkDraft(name, draft, draft.data);
    const taken = () => new SecretError(`there already is a secret named “${name}”`);
    if (must<{ id: string }[]>(await this.client.from("secrets").select("id").eq("name", name).limit(1)).length > 0) throw taken();
    const id = crypto.randomUUID();
    const { kind, description, project_key, filename } = draft;
    const sealed = await encryptSecret(key, this.userId, id, draft.data);
    await this.log({ id, name }, "create");
    const result = await this.client.from("secrets").insert({ id, name, kind, description, project_key, filename, env_names, ...sealed }).select(META_COLUMNS).single();
    if (result.error?.code === "23505") throw taken();
    return this.put(must<SecretMeta>(result));
  }

  /** Throws `SecretConflictError` when the row is no longer the one in `base`. */
  async update(base: SecretMeta, draft: SecretDraft): Promise<SecretMeta> {
    const key = this.requireKey();
    const row = await this.current(base);
    const { description, project_key } = draft;
    if (draft.data === null) {
      // Decrypted only to make sure the new description does not repeat the value.
      const data = row.kind === "value" ? await decryptSecret(key, this.userId, row.id, row) : new Uint8Array();
      checkSecretMetadata({ name: row.name, kind: row.kind, data, description });
      data.fill(0);
      return this.write(base, "update", { description, project_key });
    }
    const env_names = checkDraft(row.name, draft, draft.data);
    const { kind, filename } = draft;
    const sealed = await encryptSecret(key, this.userId, row.id, draft.data);
    return this.write(base, "update", { description, project_key, kind, filename, env_names, ...sealed });
  }

  /** Turning access on applies to the version the person looked at; turning it off always works. */
  async setAgentAccess(base: SecretMeta, on: boolean): Promise<SecretMeta> {
    if (on) await this.current(base);
    return this.write(base, on ? "allow" : "deny", { agent_access: on });
  }

  async remove(base: SecretMeta): Promise<void> {
    await this.current(base);
    await this.log(base, "delete");
    const gone = must<{ id: string }[]>(await this.client.from("secrets").delete().eq("id", base.id).eq("updated_at", base.updated_at).select("id"));
    if (gone.length === 0) throw this.conflict(base.id, await this.fetchRow(base.id));
    this.forget(base.id);
  }

  async history(id: string): Promise<SecretLogRow[]> {
    return must<SecretLogRow[]>(
      await this.client
        .from("secret_access_log")
        .select("id, action, client, created_at")
        .eq("secret_id", id)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(LOG_LIMIT),
    );
  }

  private async write(base: SecretMeta, action: SecretAction, patch: Partial<Omit<SecretRow, "id" | "name" | "updated_at">>): Promise<SecretMeta> {
    await this.log(base, action);
    let query = this.client.from("secrets").update(patch).eq("id", base.id);
    // The row may have changed since `current` looked at it.
    if (action !== "deny") query = query.eq("updated_at", base.updated_at);
    const [saved] = must<SecretMeta[]>(await query.select(META_COLUMNS));
    if (!saved) throw this.conflict(base.id, await this.fetchRow(base.id));
    return this.put(saved);
  }

  private async fetchRow(id: string): Promise<SecretRow | null> {
    return must<SecretRow[]>(await this.client.from("secrets").select(ROW_COLUMNS).eq("id", id).limit(1))[0] ?? null;
  }

  /** Checked before logging, so a stale form leaves no misleading entry. */
  private async current(base: SecretMeta): Promise<SecretRow> {
    const row = await this.fetchRow(base.id);
    if (row?.updated_at !== base.updated_at) throw this.conflict(base.id, row);
    return row;
  }

  /** Also brings the list up to date. */
  private conflict(id: string, latest: SecretRow | null): SecretConflictError {
    if (latest) this.put(latest);
    else this.forget(id);
    return new SecretConflictError(latest === null);
  }

  private async log({ id, name }: Pick<SecretMeta, "id" | "name">, action: SecretAction): Promise<void> {
    const { error } = await this.client.from("secret_access_log").insert({ secret_id: id, secret_name: name, action, client: LOG_CLIENT });
    if (error) throw new SecretError(`nothing was done, because the access log could not be written: ${error.message}`);
    this.set({ logged: this.state.logged + 1 });
  }

  private put(row: SecretMeta): SecretMeta {
    const meta = toMeta(row);
    if (this.state.secrets) {
      const secrets = [...this.state.secrets.filter((s) => s.id !== meta.id), meta].sort((a, b) => a.name.localeCompare(b.name));
      this.set({ secrets });
    }
    return meta;
  }

  private forget(id: string): void {
    if (this.state.revealed?.id === id) this.hide();
    if (this.state.secrets) this.set({ secrets: this.state.secrets.filter((s) => s.id !== id) });
  }
}

/** The rules of `brain secret set`. Returns the variable names to store. */
function checkDraft(name: string, { kind, description, filename }: SecretDraft, data: Uint8Array): string[] {
  checkSecretMetadata({ name, kind, data, description, filename: filename ?? undefined });
  if (data.length === 0) throw new SecretError("the value is empty");
  return kind === "env" ? [...secretEnvVars(data).keys()] : [];
}
