import { useSyncExternalStore } from "react";
import { defaultStore, type KeyValueStore } from "./storage.ts";

/**
 * Per-project icon (`i:<line icon>` or an emoji) and color hue, chosen in the sidebar. Kept on this Mac: the
 * `projects` table has no column for them yet (a small migration would sync them to Android).
 */
export interface ProjectStyle {
  /** `i:folder` = line icon from PROJECT_ICONS; anything else = emoji. */
  icon?: string;
  hue?: number;
}

export const PROJECT_STYLE_KEY = "cortex.projects.style";
const listeners = new Set<() => void>();
let cache: Record<string, ProjectStyle> | null = null;

function clean(value: unknown): Record<string, ProjectStyle> {
  const out: Record<string, ProjectStyle> = {};
  if (typeof value !== "object" || value === null) return out;
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw !== "object" || raw === null) continue;
    const { icon, hue } = raw as Record<string, unknown>;
    const style: ProjectStyle = {};
    if (typeof icon === "string" && /^i:[a-z]{1,24}$/.test(icon)) style.icon = icon;
    else if (typeof icon === "string" && icon.trim()) style.icon = [...icon.trim()].slice(0, 2).join("");
    if (typeof hue === "number" && Number.isFinite(hue)) style.hue = ((Math.round(hue) % 360) + 360) % 360;
    out[key] = style;
  }
  return out;
}

export function projectStyles(store: KeyValueStore = defaultStore()): Record<string, ProjectStyle> {
  if (cache) return cache;
  try {
    cache = clean(JSON.parse(store.getItem(PROJECT_STYLE_KEY) ?? "{}"));
  } catch {
    cache = {};
  }
  return cache;
}

export function setProjectStyle(key: string, style: ProjectStyle, store: KeyValueStore = defaultStore()): void {
  const next = { ...projectStyles(store), [key]: style };
  if (!style.icon && style.hue === undefined) delete next[key];
  store.setItem(PROJECT_STYLE_KEY, JSON.stringify(next));
  cache = clean(next);
  for (const listener of listeners) listener();
}

/** Forget the in-memory copy (tests, sign-out). */
export function resetProjectStyles(): void {
  cache = null;
  for (const listener of listeners) listener();
}

/** Re-render when a project's icon or color changes. */
export function useProjectStyles(): Record<string, ProjectStyle> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => projectStyles(),
  );
}
