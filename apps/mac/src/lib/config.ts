import { validateServerUrl, type ServerUrlReason } from "@cortex/core";
import { defaultStore, readJson, type KeyValueStore } from "./storage.ts";

export interface ConnectionConfig {
  url: string;
  anonKey: string;
}

const KEY = "cortex.connection";

/** `VITE_MOCK=1 pnpm tauri dev`: in-memory demo data instead of Supabase (src/dev/). */
export const MOCK_MODE = import.meta.env.DEV && import.meta.env.VITE_MOCK === "1";

/** Baked-in defaults from `.env` (Vite inlines `VITE_*` at build time). */
export function envConnection(): ConnectionConfig {
  if (MOCK_MODE) return { url: "https://mock.cortex.local", anonKey: "mock-anon-key-for-demo-data" };
  const env = import.meta.env as Record<string, string | undefined>;
  return { url: env.VITE_SUPABASE_URL ?? "", anonKey: env.VITE_SUPABASE_ANON_KEY ?? "" };
}

// Core's `error` text is Russian (Android); the Mac app localizes by reason code.
const URL_ERRORS: Record<ServerUrlReason, string> = {
  empty: "Enter the server URL",
  "invalid-chars": "The URL contains invalid characters",
  "not-https": "The URL must start with https://",
  "http-non-local": "Use https:// (http:// is only allowed for localhost)",
  credentials: "The URL must not contain a username or password",
  query: "The URL must not contain ? or #",
};

/** Returns a cleaned config or an error message. */
export function normalizeConnection(input: ConnectionConfig): ConnectionConfig | string {
  const checked = validateServerUrl(input.url);
  if (!checked.ok) return URL_ERRORS[checked.reason];
  const anonKey = input.anonKey.trim();
  if (anonKey.length < 20) return "Enter the anon key";
  return { url: checked.url, anonKey };
}

export function loadConnection(store: KeyValueStore = defaultStore()): ConnectionConfig | null {
  const saved = readJson<Partial<ConnectionConfig>>(store, KEY);
  if (saved && typeof saved.url === "string" && typeof saved.anonKey === "string") {
    const config = normalizeConnection({ url: saved.url, anonKey: saved.anonKey });
    if (typeof config !== "string") return config;
  }
  const env = normalizeConnection(envConnection());
  return typeof env === "string" ? null : env;
}

export function saveConnection(config: ConnectionConfig, store: KeyValueStore = defaultStore()): void {
  store.setItem(KEY, JSON.stringify(config));
}
