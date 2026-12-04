import { validateServerUrl } from "@cortex/core";
import { defaultStore, readJson, type KeyValueStore } from "./storage.ts";

export interface ConnectionConfig {
  url: string;
  anonKey: string;
}

const KEY = "cortex.connection";

/** Baked-in defaults from `.env` (Vite inlines `VITE_*` at build time). */
export function envConnection(): ConnectionConfig {
  const env = import.meta.env as Record<string, string | undefined>;
  return { url: env.VITE_SUPABASE_URL ?? "", anonKey: env.VITE_SUPABASE_ANON_KEY ?? "" };
}

/** Returns a cleaned config or a Russian error message. */
export function normalizeConnection(input: ConnectionConfig): ConnectionConfig | string {
  const checked = validateServerUrl(input.url);
  if (!checked.ok) return checked.error;
  const anonKey = input.anonKey.trim();
  if (anonKey.length < 20) return "Укажите anon key";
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
