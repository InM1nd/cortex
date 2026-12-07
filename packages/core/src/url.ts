const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type ServerUrlReason = "empty" | "invalid-chars" | "not-https" | "http-non-local" | "credentials" | "query";

export type ServerUrlResult = { ok: true; url: string } | { ok: false; reason: ServerUrlReason; error: string };

const SERVER_URL_ERRORS: Record<ServerUrlReason, string> = {
  empty: "Enter the server URL",
  "invalid-chars": "The URL contains invalid characters",
  "not-https": "The URL must start with https://",
  "http-non-local": "Use https:// (http:// is only allowed for localhost)",
  credentials: "The URL must not contain a username or password",
  query: "The URL must not contain ? or #",
};

function fail(reason: ServerUrlReason): ServerUrlResult {
  return { ok: false, reason, error: SERVER_URL_ERRORS[reason] };
}

/**
 * Validates a Cortex/Supabase server URL entered by a user or read from config.
 * Requires https://, except http://localhost and http://127.0.0.1 for local development.
 * Rejects other schemes (javascript:, file:, data:), embedded credentials, query and fragment.
 * Returns the URL without a trailing slash.
 */
export function validateServerUrl(input: string): ServerUrlResult {
  const raw = input.trim();
  if (!raw) return fail("empty");
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return fail("invalid-chars");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return fail("not-https");
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === "http:") {
    if (!LOCAL_HOSTS.has(host)) return fail("http-non-local");
  } else if (parsed.protocol !== "https:") {
    return fail("not-https");
  }
  if (!host) return fail("empty");
  if (parsed.username || parsed.password) return fail("credentials");
  if (parsed.search || parsed.hash) return fail("query");
  const path = parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.protocol}//${parsed.host}${path}` };
}

/** Only http(s) links leave the app from rendered markdown or attachments (no javascript:, file:, data:). */
export function isSafeExternalUrl(input: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(input)) return false;
  try {
    const { protocol, username, password } = new URL(input.trim());
    return (protocol === "https:" || protocol === "http:") && !username && !password;
  } catch {
    return false;
  }
}
