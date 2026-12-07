import type { KeyValueStore } from "./secureStorage";

const memory = new Map<string, string>();

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Browser preview: localStorage (memory when blocked). Not a secure store; never ship secrets to web builds. */
export const secureStore: KeyValueStore = {
  async getItemAsync(key) {
    return storage()?.getItem(key) ?? memory.get(key) ?? null;
  },
  async setItemAsync(key, value) {
    const local = storage();
    if (local) local.setItem(key, value);
    else memory.set(key, value);
  },
  async deleteItemAsync(key) {
    storage()?.removeItem(key);
    memory.delete(key);
  },
};
