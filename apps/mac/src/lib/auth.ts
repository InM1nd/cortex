import type { Session } from "@supabase/supabase-js";
import { defaultStore, type KeyValueStore } from "./storage.ts";
import { ensureUserDefaults, type CortexClient } from "./supabase.ts";

const LAST_USER_KEY = "cortex.lastSignedInUserId";

/**
 * The last user who signed in on this Mac. Kept across expired/unrefreshable sessions (offline
 * wake-up), cleared only by an explicit sign-out, so capture never sits behind a login screen.
 */
export function lastSignedInUserId(store: KeyValueStore = defaultStore()): string | null {
  return store.getItem(LAST_USER_KEY);
}

export function rememberUser(userId: string, store: KeyValueStore = defaultStore()): void {
  store.setItem(LAST_USER_KEY, userId);
}

export function forgetUser(store: KeyValueStore = defaultStore()): void {
  store.removeItem(LAST_USER_KEY);
}

export type CaptureAccess =
  | { allowed: true; ownerId: string; mode: "online" | "offline" }
  | { allowed: false; ownerId: null; mode: "signed-out" };

/**
 * Who owns a capture made right now. A live session wins; otherwise the remembered user, so a
 * Mac that woke up offline with an expired JWT still queues locally. The outbox only uploads an
 * item once that same user has a valid session again.
 */
export function captureAccess(session: Pick<Session, "user"> | null, lastUserId: string | null): CaptureAccess {
  if (session) return { allowed: true, ownerId: session.user.id, mode: "online" };
  if (lastUserId) return { allowed: true, ownerId: lastUserId, mode: "offline" };
  return { allowed: false, ownerId: null, mode: "signed-out" };
}

/** Never throws: an unreachable server or an expired token both read as "no session". */
export async function currentSession(client: CortexClient | null): Promise<Session | null> {
  if (!client) return null;
  try {
    const { data } = await client.auth.getSession();
    return data.session;
  } catch {
    return null;
  }
}

async function afterSignIn(client: CortexClient, session: Session | null, store: KeyValueStore): Promise<void> {
  if (!session) throw new Error("The server didn't return a session");
  rememberUser(session.user.id, store);
  await ensureUserDefaults(client);
}

export async function signInWithPassword(
  client: CortexClient,
  email: string,
  password: string,
  store: KeyValueStore = defaultStore(),
): Promise<void> {
  const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw new Error(error.message);
  await afterSignIn(client, data.session, store);
}

export async function sendEmailOtp(client: CortexClient, email: string): Promise<void> {
  const { error } = await client.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: false } });
  if (error) throw new Error(error.message);
}

export async function verifyEmailOtp(
  client: CortexClient,
  email: string,
  token: string,
  store: KeyValueStore = defaultStore(),
): Promise<void> {
  const { data, error } = await client.auth.verifyOtp({ email: email.trim(), token: token.trim(), type: "email" });
  if (error) throw new Error(error.message);
  await afterSignIn(client, data.session, store);
}

/**
 * Forget this Mac's user, then end the session. `local` scope still revokes this session's refresh
 * token on the server when online (supabase-js sends the logout request), but leaves the phone signed in.
 */
export async function signOut(client: CortexClient | null, store: KeyValueStore = defaultStore()): Promise<void> {
  forgetUser(store);
  if (client) await client.auth.signOut({ scope: "local" });
}
