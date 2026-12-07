import { useSyncExternalStore } from "react";
import { secureStore } from "./secureStore";

/** Per-device project mark: `icon` is `i:<name>` (line icon), an emoji, or absent (color dot). */
export interface ProjectStyle {
  icon?: string;
  hue?: number;
}
export type ProjectStyles = Readonly<Record<string, ProjectStyle>>;

export const PROJECT_STYLE_KEY = "cortex.projects.style";

/** Mac `PROJECT_HUES`; the first 8 are the automatic (hashed) palette. */
export const PROJECT_HUES = [250, 160, 90, 300, 200, 130, 340, 60, 25, 280] as const;

/** Gamut-mapped sRGB of the Mac OKLCH project colors, per hue. */
export const HUE_HEX: Readonly<Record<number, string>> = {
  250: "#60AAF3",
  160: "#4CBD88",
  90: "#C4A032",
  300: "#B191EA",
  200: "#00BBC3",
  130: "#89B559",
  340: "#DA83BE",
  60: "#DF8F48",
  25: "#EB827B",
  280: "#959AF4",
};

export const SHARED_COLOR = "#9E9E9E";
export const NO_PROJECT_COLOR = "#717171";

/** Deterministic hue for a key (same hash as the Mac app), over the first 8 hues. */
export function autoHue(key: string): number {
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PROJECT_HUES[hash % 8] ?? PROJECT_HUES[0];
}

export function projectColor(key: string | null, styles?: ProjectStyles): string {
  if (key === null) return NO_PROJECT_COLOR;
  const hue = styles?.[key]?.hue;
  if (hue !== undefined && HUE_HEX[hue]) return HUE_HEX[hue];
  if (key === "_shared") return SHARED_COLOR;
  return HUE_HEX[autoHue(key)] ?? HUE_HEX[250]!;
}

/** Stored JSON -> styles; drops malformed entries. */
export function parseProjectStyles(raw: string | null): Record<string, ProjectStyle> {
  try {
    const data: unknown = raw ? JSON.parse(raw) : {};
    if (!data || typeof data !== "object") return {};
    const out: Record<string, ProjectStyle> = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const { icon, hue } = value as { icon?: unknown; hue?: unknown };
      const style: ProjectStyle = {};
      if (typeof icon === "string" && icon.trim()) style.icon = icon.trim();
      if (typeof hue === "number" && HUE_HEX[hue]) style.hue = hue;
      out[key] = style;
    }
    return out;
  } catch {
    return {};
  }
}

let styles: ProjectStyles = {};
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: ProjectStyles) {
  styles = next;
  for (const listener of listeners) listener();
}

function persist() {
  void secureStore.setItemAsync(PROJECT_STYLE_KEY, JSON.stringify(styles)).catch(() => undefined);
}

export function loadProjectStyles(): Promise<void> {
  loaded ??= secureStore
    .getItemAsync(PROJECT_STYLE_KEY)
    .catch(() => null)
    .then((raw) => publish({ ...parseProjectStyles(raw), ...styles }));
  return loaded;
}

export function getProjectStyles(): ProjectStyles {
  return styles;
}

/** Saves the mark for one project; an empty style removes the entry (dot + automatic color). */
export async function setProjectStyle(key: string, style: ProjectStyle): Promise<void> {
  await loadProjectStyles();
  const next = { ...styles };
  const clean: ProjectStyle = {};
  if (style.icon?.trim()) clean.icon = style.icon.trim();
  if (style.hue !== undefined && HUE_HEX[style.hue]) clean.hue = style.hue;
  if (clean.icon === undefined && clean.hue === undefined) delete next[key];
  else next[key] = clean;
  publish(next);
  persist();
}

/** Sign-out: marks belong to the account's projects. */
export async function resetProjectStyles(): Promise<void> {
  publish({});
  await secureStore.deleteItemAsync(PROJECT_STYLE_KEY).catch(() => undefined);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void loadProjectStyles();
  return () => listeners.delete(listener);
}

export function useProjectStyles(): ProjectStyles {
  return useSyncExternalStore(subscribe, getProjectStyles, getProjectStyles);
}
