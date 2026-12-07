import type { LocalFiles } from "./outboxSync";

/** Browser preview stand-in for `files.ts`: picked files stay as their blob/data URIs. */
export async function persistToOutbox(uri: string, _name: string, _move = false): Promise<string> {
  return uri;
}

export function fileSize(_uri: string): number | null {
  return null;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const localFiles: LocalFiles = {
  async read(uri) {
    // Simulated recordings have no bytes behind them.
    if (uri.startsWith("demo:")) return new Uint8Array(new ArrayBuffer(0));
    return new Uint8Array(await (await fetch(uri)).arrayBuffer());
  },
  sha256: async (bytes) => toHex(await crypto.subtle.digest("SHA-256", bytes)),
  async remove(uri) {
    if (uri.startsWith("blob:")) URL.revokeObjectURL(uri);
  },
};

export async function downloadAndOpen(url: string, _filename: string): Promise<void> {
  window.open(url, "_blank", "noopener");
}
