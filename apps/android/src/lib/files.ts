import { Directory, File, Paths } from "expo-file-system";
import * as Crypto from "expo-crypto";
import type { LocalFiles } from "./outboxSync";

/** Files queued for upload live here (not cache), so Android cannot evict them before sync. */
export function outboxDir(): Directory {
  const dir = new Directory(Paths.document, "outbox");
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function safeName(name: string): string {
  return name.replace(/[^\w.\-]+/g, "_").slice(-80) || "file";
}

/** Copy (or move, for our own temp recordings) a file into the outbox directory. */
export async function persistToOutbox(uri: string, name: string, move = false): Promise<string> {
  const dest = new File(outboxDir(), `${Crypto.randomUUID()}-${safeName(name)}`);
  const source = new File(uri);
  if (move) await source.move(dest);
  else await source.copy(dest);
  return dest.uri;
}

export function fileSize(uri: string): number | null {
  try {
    const file = new File(uri);
    return file.exists ? file.size : null;
  } catch {
    return null;
  }
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const localFiles: LocalFiles = {
  read: (uri) => new File(uri).bytes(),
  sha256: async (bytes) => toHex(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes)),
  async remove(uri) {
    if (!uri.startsWith(outboxDir().uri)) return;
    const file = new File(uri);
    if (file.exists) file.delete();
  },
};

/** Download a signed URL into cache and hand it to the system viewer (ACTION_VIEW). */
export async function downloadAndOpen(url: string, filename: string): Promise<void> {
  const file = await File.downloadFileAsync(url, new File(Paths.cache, `att-${safeName(filename)}`), { idempotent: true });
  await file.preview();
}
