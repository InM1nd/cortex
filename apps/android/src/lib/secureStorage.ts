export interface KeyValueStore {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export interface AsyncStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** SecureStore warns above 2048 bytes; a Supabase session (JWT + refresh + user) is bigger. */
export const CHUNK_SIZE = 1800;

const countKey = (key: string) => `${key}.n`;
const chunkKey = (key: string, index: number) => `${key}.${index}`;

/** Splits values across `<key>.0..n-1` with the chunk count stored in `<key>.n`. */
export function createChunkedStorage(kv: KeyValueStore, chunkSize = CHUNK_SIZE): AsyncStorageLike {
  async function readCount(key: string): Promise<number> {
    const raw = await kv.getItemAsync(countKey(key));
    const count = raw === null ? 0 : Number.parseInt(raw, 10);
    return Number.isFinite(count) && count > 0 ? count : 0;
  }

  async function removeChunks(key: string, from: number, to: number): Promise<void> {
    for (let index = from; index < to; index += 1) await kv.deleteItemAsync(chunkKey(key, index));
  }

  return {
    async getItem(key) {
      const count = await readCount(key);
      if (count === 0) return null;
      const chunks: string[] = [];
      for (let index = 0; index < count; index += 1) {
        const chunk = await kv.getItemAsync(chunkKey(key, index));
        if (chunk === null) return null; // torn write: treat as signed out rather than a corrupt session
        chunks.push(chunk);
      }
      return chunks.join("");
    },
    async setItem(key, value) {
      const previous = await readCount(key);
      const count = Math.max(1, Math.ceil(value.length / chunkSize));
      for (let index = 0; index < count; index += 1) {
        await kv.setItemAsync(chunkKey(key, index), value.slice(index * chunkSize, (index + 1) * chunkSize));
      }
      await kv.setItemAsync(countKey(key), String(count));
      await removeChunks(key, count, previous);
    },
    async removeItem(key) {
      const count = await readCount(key);
      await kv.deleteItemAsync(countKey(key));
      await removeChunks(key, 0, count);
    },
  };
}
