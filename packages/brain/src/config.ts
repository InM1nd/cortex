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

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message } = error as { message: unknown };
    if (typeof message === "string") return message;
  }
  return String(error);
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
