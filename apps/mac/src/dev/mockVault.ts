/**
 * Fake vault for the dev mock. The key and every value are made up; the encryption is the real one.
 * `?vault=locked|setup|wrong|refused|offline|empty` in the page URL shows the other states.
 */
import { createKeyCheck, encryptSecret, secretEnvVars, type SecretKind } from "@cortex/core";
import type { SecretDevice } from "../lib/vaultKey.ts";
import { MOCK_USER } from "./mockData.ts";

type Row = Record<string, unknown>;

export const MOCK_VAULT_KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const CLIPBOARD_MS = 60_000;

export const mockVaultState = () => new URLSearchParams(globalThis.location?.search ?? "").get("vault");

let stored: Uint8Array | null | undefined;

export const mockDevice: SecretDevice = {
  async readKey() {
    const state = mockVaultState();
    if (state === "refused") throw "macOS Keychain refused to read the vault key (exit 128)"; // Tauri rejects with the bare string.
    if (stored === undefined) stored = state === "locked" ? null : state === "wrong" ? new Uint8Array(32) : MOCK_VAULT_KEY;
    return stored && Uint8Array.from(stored);
  },
  async createKey(_userId, key) {
    stored = Uint8Array.from(key);
  },
  async copy(text) {
    await navigator.clipboard.writeText(text);
    setTimeout(() => {
      void navigator.clipboard.readText().then((now) => (now === text ? navigator.clipboard.writeText("") : undefined));
    }, CLIPBOARD_MS);
  },
};

const ENV = `# Fake values for the demo
DATABASE_URL="postgres://demo.invalid/cortex"   # local only

API_KEY=not-a-real-key
MODE=demo
GREETING='two
lines'
`;

const SECRETS: { name: string; kind: SecretKind; value: string; description: string; project: string | null; hours: number; filename?: string; access?: boolean }[] = [
  { name: "cortex-env", kind: "env", value: ENV, description: "Local development", project: "inm1nd/cortex", hours: 2, filename: ".env", access: true },
  { name: "demo-db-password", kind: "value", value: "correct horse battery staple", description: "Demo database, read only", project: "inm1nd/cortex", hours: 30 },
  { name: "deploy-key", kind: "file", value: "This is not a key.\nIt only looks like a file.\n", description: "", project: "inm1nd/tabula", hours: 200, filename: "deploy_demo" },
  { name: "wifi-guest", kind: "value", value: "fake-guest-wifi", description: "Guest network at home", project: null, hours: 900 },
];

export async function seedSecrets(tables: Record<string, Row[]>): Promise<void> {
  Object.assign(tables, { secret_vaults: [], secrets: [], secret_access_log: [] });
  const state = mockVaultState();
  if (state === "setup") return;
  const owner_id = MOCK_USER.id;
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  tables.secret_vaults?.push({ owner_id, ...(await createKeyCheck(MOCK_VAULT_KEY, owner_id)) });
  if (state === "empty") return;
  for (const [i, { name, kind, value, description, project, hours, filename = null, access = false }] of SECRETS.entries()) {
    const id = `00000000-0000-4000-8000-0000000007${String(i).padStart(2, "0")}`;
    const data = new TextEncoder().encode(value);
    tables.secrets?.push({
      id, owner_id, name, kind, description, filename, project_key: project, agent_access: access,
      env_names: kind === "env" ? [...secretEnvVars(data).keys()] : [],
      created_at: ago(hours + 10), updated_at: ago(hours),
      ...(await encryptSecret(MOCK_VAULT_KEY, owner_id, id, data)),
    });
    const log = (action: string, client: string, at: number) =>
      tables.secret_access_log?.push({ id: (tables.secret_access_log.length ?? 0) + 1, owner_id, secret_id: id, secret_name: name, action, client, created_at: ago(at) });
    log("create", "cli@demo-mac", hours + 10);
    if (access) {
      log("allow", "cli@demo-mac", hours + 9);
      log("run", "cli-noninteractive@demo-mac", hours + 1);
    }
  }
}
