const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Machine-readable failure reason, so each app can localize `error` (Russian by default). */
export type ServerUrlReason = "empty" | "invalid-chars" | "not-https" | "http-non-local" | "credentials" | "query";

export type ServerUrlResult = { ok: true; url: string } | { ok: false; reason: ServerUrlReason; error: string };

/**
 * Validates a Cortex/Supabase server URL entered by a user or read from config.
 * Requires https://, except http://localhost and http://127.0.0.1 for local development.
 * Rejects other schemes (javascript:, file:, data:), embedded credentials, query and fragment.
 * Returns the URL without a trailing slash.
 */
export function validateServerUrl(input: string): ServerUrlResult {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: "empty", error: "Укажите адрес сервера" };
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: "invalid-chars", error: "Адрес содержит недопустимые символы" };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "not-https", error: "Адрес должен начинаться с https://" };
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === "http:") {
    if (!LOCAL_HOSTS.has(host)) return { ok: false, reason: "http-non-local", error: "Используйте https:// (http:// разрешён только для localhost)" };
  } else if (parsed.protocol !== "https:") {
    return { ok: false, reason: "not-https", error: "Адрес должен начинаться с https://" };
  }
  if (!host) return { ok: false, reason: "empty", error: "Укажите адрес сервера" };
  if (parsed.username || parsed.password) return { ok: false, reason: "credentials", error: "Адрес не должен содержать логин или пароль" };
  if (parsed.search || parsed.hash) return { ok: false, reason: "query", error: "Адрес не должен содержать ? или #" };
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
