import { createChunkedStorage, type KeyValueStore } from "./secureStorage";
import { TRANSCRIBE_ROUTE_KEY } from "./transcribe";

export const LAST_USER_KEY = "cortex.lastSignedInUserId";

/**
 * The last user who signed in on this device, kept in SecureStore across expired or
 * unrefreshable sessions (phone offline when the JWT expired) and cleared only by an explicit
 * sign-out. Capture keeps working offline under this id; nothing uploads until that same user
 * has a valid session again.
 */
export async function lastSignedInUserId(kv: KeyValueStore): Promise<string | null> {
  return kv.getItemAsync(LAST_USER_KEY);
}

export async function rememberUser(kv: KeyValueStore, userId: string): Promise<void> {
  await kv.setItemAsync(LAST_USER_KEY, userId);
}

export async function forgetUser(kv: KeyValueStore): Promise<void> {
  await kv.deleteItemAsync(LAST_USER_KEY);
}

export type CaptureAccess =
  | { allowed: true; ownerId: string; mode: "online" | "offline" }
  | { allowed: false; ownerId: null; mode: "signed-out" };

/** A live session wins; otherwise the remembered user, so an offline phone still queues captures. */
export function captureAccess(sessionUserId: string | null, lastUserId: string | null): CaptureAccess {
  if (sessionUserId) return { allowed: true, ownerId: sessionUserId, mode: "online" };
  if (lastUserId) return { allowed: true, ownerId: lastUserId, mode: "offline" };
  return { allowed: false, ownerId: null, mode: "signed-out" };
}

export interface AccountCache {
  /** Scopes every cache read/write to this user (null: no reads, no writes). */
  setUser(userId: string | null): void;
  /** Deletes cached notes/projects of every user. */
  wipe(): Promise<void>;
}

/**
 * A session for `userId` became active. A different account than the remembered one wipes the
 * read cache first, so nothing of the previous account is ever shown to the new one.
 */
export async function onSignedIn(kv: KeyValueStore, cache: AccountCache, userId: string): Promise<void> {
  const previous = await lastSignedInUserId(kv);
  if (previous !== null && previous !== userId) {
    await cache.wipe();
    await createChunkedStorage(kv).removeItem(TRANSCRIBE_ROUTE_KEY);
  }
  await rememberUser(kv, userId);
  cache.setUser(userId);
}

/** Explicit sign-out: drop the session, the remembered user and the read cache. */
export async function signOutAndWipe(
  kv: KeyValueStore,
  cache: AccountCache,
  signOut: () => Promise<unknown>,
): Promise<void> {
  // Local wipe first: a failed network sign-out must not leave the cache readable.
  cache.setUser(null);
  await cache.wipe();
  await forgetUser(kv);
  await createChunkedStorage(kv).removeItem(TRANSCRIBE_ROUTE_KEY);
  await signOut().catch(() => undefined);
}
