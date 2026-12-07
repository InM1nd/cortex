import { MAX_ATTACHMENT_BYTES } from "@cortex/core";
import type { NewAttachment } from "./outboxSync";

export const SCHEME = "cortex";

export type CaptureMode = "voice" | "text";

export type CortexLink =
  | { screen: "capture"; mode: CaptureMode | null }
  | { screen: "share" }
  | { screen: "inbox" }
  | { screen: "feed" }
  | { screen: "projects" }
  | { screen: "settings" }
  | { screen: "note"; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Accepts `cortex://capture?mode=voice`, `cortex:///inbox`, `/note/<id>` or `capture?mode=text`.
 * expo-share-intent opens the app with `cortex://dataUrl=cortexShareKey…`, which maps to `share`.
 */
export function parseCortexLink(input: string): CortexLink | null {
  const raw = input.trim();
  if (raw.includes("dataUrl=")) return { screen: "share" };

  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw);
  if (schemeMatch && schemeMatch[1]?.toLowerCase() !== SCHEME) return null;
  const rest = schemeMatch ? raw.slice(schemeMatch[0].length) : raw;

  const [pathPart = "", query = ""] = rest.split("#")[0]?.split("?") ?? [];
  const segments = pathPart.split("/").filter((segment) => segment.length > 0);
  const params = new URLSearchParams(query);
  const [first = "", second] = segments;

  switch (first.toLowerCase()) {
    case "":
    case "capture": {
      const mode = params.get("mode");
      if (params.get("share") === "1") return { screen: "share" };
      // A bare `cortex://` opens the app on Inbox, like the launcher icon.
      if (first === "" && !mode) return { screen: "inbox" };
      return { screen: "capture", mode: mode === "voice" || mode === "text" ? mode : null };
    }
    case "inbox":
      return { screen: "inbox" };
    case "feed":
      return { screen: "feed" };
    case "projects":
      return { screen: "projects" };
    case "settings":
      return { screen: "settings" };
    case "note":
      return second && UUID.test(second) ? { screen: "note", id: second.toLowerCase() } : null;
    default:
      return null;
  }
}

export function linkToHref(link: CortexLink): string {
  switch (link.screen) {
    case "capture":
      return link.mode ? `/capture?mode=${link.mode}` : "/capture";
    case "share":
      return "/capture?share=1";
    case "note":
      return `/note/${link.id}`;
    default:
      return `/${link.screen}`;
  }
}

/** For `app/+native-intent.tsx`: unknown links land on `/` (Inbox) instead of a 404. */
export function redirectSystemPathFor(path: string): string {
  const link = parseCortexLink(path);
  return link ? linkToHref(link) : "/";
}

export interface SharedFile {
  path: string;
  fileName?: string | null;
  mimeType?: string | null;
  size: number | null;
}

/** Structural subset of expo-share-intent's `ShareIntent`, so this stays testable in Node. */
export interface SharedPayload {
  text?: string | null;
  webUrl?: string | null;
  meta?: { title?: string | undefined } | null;
  files?: readonly SharedFile[] | null;
}

export interface ShareDraft {
  text: string;
  files: NewAttachment[];
  rejected: { name: string; reason: string }[];
}

export function shareToDraft(payload: SharedPayload): ShareDraft {
  const parts: string[] = [];
  const title = payload.meta?.title?.trim();
  const text = payload.text?.trim();
  const url = payload.webUrl?.trim();
  if (title && !text?.includes(title)) parts.push(title);
  if (text) parts.push(text);
  if (url && !text?.includes(url)) parts.push(url);

  const files: NewAttachment[] = [];
  const rejected: ShareDraft["rejected"] = [];
  for (const file of payload.files ?? []) {
    const name = file.fileName?.trim() || file.path.split("/").pop() || "file";
    if (file.size !== null && file.size > MAX_ATTACHMENT_BYTES) {
      rejected.push({ name, reason: "larger than 25 MB" });
      continue;
    }
    files.push({
      uri: file.path,
      name,
      mime: file.mimeType?.trim() || "application/octet-stream",
      // Unknown size is re-checked against the real bytes before upload.
      bytes: file.size ?? 0,
    });
  }
  return { text: parts.join("\n"), files, rejected };
}
