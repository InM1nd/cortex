/** Request and data hygiene shared by every function. Pure: no Supabase or network imports. */

/** Webhook and search bodies are tiny ({ capture_id } or a query); anything larger is rejected. */
export const MAX_JSON_BYTES = 64 * 1024;

/** Returned by readJsonLimited when the body exceeds the limit. */
export const PAYLOAD_TOO_LARGE: unique symbol = Symbol("payload too large");

/**
 * Constant-time comparison over UTF-8 bytes. The loop always runs over `expected`, so timing
 * leaks neither a matching prefix nor where the inputs differ; a length mismatch still fails.
 */
export function timingSafeEqual(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** Reads a body up to `maxBytes` (declared or streamed); null when there is no body. */
export async function readBodyLimited(
  req: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null | typeof PAYLOAD_TOO_LARGE> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await req.body?.cancel();
    return PAYLOAD_TOO_LARGE;
  }
  if (!req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return PAYLOAD_TOO_LARGE;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Reads a JSON body up to `maxBytes` (declared or streamed). Invalid JSON yields undefined. */
export async function readJsonLimited(
  req: Request,
  maxBytes = MAX_JSON_BYTES,
): Promise<unknown | typeof PAYLOAD_TOO_LARGE> {
  const bytes = await readBodyLimited(req, maxBytes);
  if (bytes === PAYLOAD_TOO_LARGE || bytes === null) return bytes ?? undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/**
 * Service-role functions download by path, bypassing Storage RLS. A row's path must sit in its
 * owner's folder with no `.`/`..`/empty segments or backslashes (mirrors cortex_is_owned_path).
 */
export function isOwnedStoragePath(ownerId: string, path: string): boolean {
  if (!ownerId || !path || path.includes("\\") || path.includes("\0")) return false;
  const segments = path.split("/");
  if (segments[0] !== ownerId || segments.length < 2) return false;
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export function assertOwnedStoragePath(ownerId: string, path: string): void {
  if (!isOwnedStoragePath(ownerId, path)) throw new Error("storage path is outside the owner's folder");
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted-key]"],
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, "[redacted]"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted]"],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, "[redacted]"],
  [/\bAQ\.[0-9A-Za-z_-]{20,}/g, "[redacted]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted-jwt]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  [/([?&](?:key|api_key|apikey|token|access_token|secret)=)[^&\s"']+/gi, "$1[redacted]"],
  [/\b(postgres(?:ql)?:\/\/)[^\s"']+/gi, "$1[redacted]"],
];

/** Strips API keys, JWTs, bearer tokens and connection strings from text bound for logs or users. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}
