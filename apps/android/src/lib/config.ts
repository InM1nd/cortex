import { validateServerUrl } from "@cortex/core";
import * as SecureStore from "expo-secure-store";

export interface ConnectionConfig {
  url: string;
  anonKey: string;
}

const KEY = "cortex.connection";

/** Baked-in defaults from `.env` (Expo inlines `EXPO_PUBLIC_*` at build time). */
export function envConnection(): ConnectionConfig {
  return {
    url: process.env.EXPO_PUBLIC_SUPABASE_URL ?? "",
    anonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "",
  };
}

/** Returns a cleaned config or an English error message. */
export function normalizeConnection(input: ConnectionConfig): ConnectionConfig | string {
  const checked = validateServerUrl(input.url);
  if (!checked.ok) return checked.error;
  const anonKey = input.anonKey.trim();
  if (anonKey.length < 20) return "Enter the anon key";
  return { url: checked.url, anonKey };
}

export async function loadConnection(): Promise<ConnectionConfig | null> {
  const raw = await SecureStore.getItemAsync(KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ConnectionConfig>;
      if (typeof parsed.url === "string" && typeof parsed.anonKey === "string") {
        const config = normalizeConnection({ url: parsed.url, anonKey: parsed.anonKey });
        if (typeof config !== "string") return config;
      }
    } catch {
      // fall through to env defaults
    }
  }
  const env = normalizeConnection(envConnection());
  return typeof env === "string" ? null : env;
}

export async function saveConnection(config: ConnectionConfig): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(config));
}
