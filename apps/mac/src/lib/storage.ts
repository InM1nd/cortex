/** Synchronous key-value store; `localStorage` in the webview, a Map in tests. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function memoryStore(initial: Record<string, string> = {}): KeyValueStore {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

let fallback: KeyValueStore | null = null;

/** `localStorage` when available (it can throw in private/locked contexts), memory otherwise. */
export function defaultStore(): KeyValueStore {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.getItem("cortex.probe");
      return localStorage;
    }
  } catch {
    // fall through
  }
  fallback ??= memoryStore();
  return fallback;
}

export function readJson<T>(store: KeyValueStore, key: string): T | null {
  const raw = store.getItem(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
