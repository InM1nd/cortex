import { isTauri, loadSqlite } from "./tauriBridge.ts";
import { OutboxSyncEngine, memoryBlobStore, memoryOutboxStore, sqliteOutbox } from "./outbox.ts";
import { createSupabaseRemote } from "./remote.ts";
import type { CortexClient } from "./supabase.ts";

/** The engine reads whichever client is current (connection can change at runtime). */
export const clientRef: { current: CortexClient | null } = { current: null };

let engine: Promise<OutboxSyncEngine> | null = null;

/**
 * One engine per window. Inside Tauri both windows share `sqlite:cortex.db` (the Rust plugin
 * holds the pool), so a capture queued in the spotlight is visible to the main window's flush.
 */
export function getOutboxEngine(): Promise<OutboxSyncEngine> {
  engine ??= (async () => {
    // shortcut: browser/dev preview keeps the outbox in memory only; Tauri builds persist to SQLite.
    const { store, blobs } = isTauri()
      ? await sqliteOutbox(await loadSqlite("sqlite:cortex.db"))
      : { store: memoryOutboxStore(), blobs: memoryBlobStore() };
    const created = new OutboxSyncEngine({
      store,
      blobs,
      remote: createSupabaseRemote(() => clientRef.current),
      uuid: () => crypto.randomUUID(),
      random: Math.random,
    });
    await created.recover();
    return created;
  })();
  return engine;
}
