import { mockDevice } from "../dev/mockVault.ts";
import { invoke, isTauri } from "./tauriBridge.ts";

/** Same as `KEEP` in src-tauri/src/clipboard.rs. */
export const CLIPBOARD_SECONDS = 60;

/** What Secrets needs from this Mac; Rust commands that only the main window may call (capabilities/main.json). */
export interface SecretDevice {
  /** The vault key the `brain` CLI keeps in the macOS Keychain; null when there is none. */
  readKey(userId: string): Promise<Uint8Array | null>;
  /** Fails when this Mac holds a different key. */
  createKey(userId: string, key: Uint8Array): Promise<void>;
  /** Copies, and clears the clipboard after CLIPBOARD_SECONDS unless something else was copied since. */
  copy(text: string): Promise<void>;
}

const mac: SecretDevice = {
  async readKey(userId) {
    if (!isTauri()) return null;
    // Raw bytes, or a number array where the webview falls back to postMessage. Empty: no key.
    const key = new Uint8Array(await invoke<ArrayBuffer | number[]>("vault_key_read", { userId }));
    return key.length === 0 ? null : key;
  },
  async createKey(userId, key) {
    await invoke("vault_key_create", { userId, key: Array.from(key) });
  },
  async copy(text) {
    await invoke("copy_secret", { text });
  },
};

// Same check as in supabase.ts, inlined so Vite drops src/dev/ from builds. Demo mode must not touch the real Keychain.
export const secretDevice: SecretDevice = import.meta.env.DEV && import.meta.env.VITE_MOCK === "1" ? mockDevice : mac;
