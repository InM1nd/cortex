import { isSafeExternalUrl } from "@cortex/core";
import { isTauri } from "./tauriBridge.ts";

/** Markdown `urlTransform`: unsafe schemes (javascript:, vbscript:, data:, file:) become no link. */
export function safeMarkdownUrl(url: string): string {
  return isSafeExternalUrl(url) ? url : "";
}

/**
 * Opens an http(s) URL in the default browser (tauri-plugin-opener, scoped to http/https in
 * capabilities/default.json). Anything else is refused before it reaches the shell.
 */
export async function openExternal(url: string): Promise<void> {
  if (!isSafeExternalUrl(url)) throw new Error("Ссылка заблокирована: разрешены только http(s)");
  if (isTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
