import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Default server for `brain login`; no built-in host, so it comes from `--url` or the env. */
export const DEFAULT_URL = process.env.CORTEX_SUPABASE_URL ?? "";
/** brain_get default: ~4000 tokens of whole notes. */
export const DEFAULT_GET_BYTES = 16_000;
export const NETWORK_TIMEOUT_MS = 8_000;

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CORTEX_CONFIG_DIR ?? join(homedir(), ".config", "cortex");
}

export function mirrorDir(override?: string, env: NodeJS.ProcessEnv = process.env): string {
  const dir = override ?? env.CORTEX_MIRROR_DIR ?? join(homedir(), "brain");
  return resolve(dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir);
}

const REDACTED = "[REDACTED]";

/** Strips bearer credentials. Redact before truncating: a cut-off token no longer looks like one. */
export function redactSecrets(text: string): string {
  return (
    text
      // JSON fields, also inside an escaped JSON string (`\"access_token\":\"…`) or cut off before the closing quote.
      .replace(/(\\*"(?:access_token|refresh_token|accessToken|refreshToken)\\*"\s*:\s*\\*")(?:\\.|[^"\\])*/g, `$1${REDACTED}`)
      .replace(/\b(Bearer\s+)[^\s"',;]+/gi, `$1${REDACTED}`)
      // Whole JWTs, truncated ones, and long base64url JSON.
      .replace(/eyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){1,2}|eyJ[A-Za-z0-9_-]{20,}/g, REDACTED)
  );
}

/** The error's message without credentials; safe to print, log or hand to an agent. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return redactSecrets(error.message);
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message } = error as { message: unknown };
    if (typeof message === "string") return redactSecrets(message);
  }
  return redactSecrets(String(error));
}

/** Raised when the server cannot be reached; callers fall back to the local mirror. */
export class OfflineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfflineError";
  }
}

/** fetch with a timeout; network failures and gateway errors become `OfflineError`. */
export async function fetchOnline(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = NETWORK_TIMEOUT_MS,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new OfflineError(`cannot reach ${new URL(url).origin}: ${errorMessage(error)}`);
  }
  if (response.status === 502 || response.status === 503 || response.status === 504) {
    throw new OfflineError(`server unavailable (${response.status})`);
  }
  return response;
}
