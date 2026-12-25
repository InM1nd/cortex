import { useSyncExternalStore } from "react";
import { defaultStore } from "../lib/storage.ts";

/** A UI preference persisted in localStorage; the first value is the default. */
export function pref<T extends string>(key: string, values: readonly [T, ...T[]]) {
  const listeners = new Set<() => void>();
  const get = (): T => {
    const saved = defaultStore().getItem(key);
    return values.find((v) => v === saved) ?? values[0];
  };
  const set = (value: T) => {
    defaultStore().setItem(key, value);
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return { get, set, use: () => useSyncExternalStore(subscribe, get) };
}

/** Two skins over one component tree; CSS keys off `<html data-ui>`. Console is the default. */
export type UiStyle = "console" | "desk";
const style = pref<UiStyle>("cortex.ui.style", ["console", "desk"]);

export const savedUiStyle = style.get;
export const useUiStyle = style.use;

/** Note text size; "auto" follows the skin (Console 13px, Desk 15px). */
export type TextSize = "auto" | "13" | "14" | "15" | "16" | "17";
const textSize = pref<TextSize>("cortex.ui.textSize", ["auto", "13", "14", "15", "16", "17"]);
export const useTextSize = textSize.use;
export function setTextSize(value: TextSize): void {
  textSize.set(value);
  applyUiStyle();
}

/** How a note opens: "auto" = Console in the editor, Desk ready to read. */
export const noteOpenMode = pref("cortex.notes.open", ["auto", "edit", "preview"] as const);

/** Light or dark; "skin" = Console dark, Desk light. "system" follows macOS. */
export type ThemePref = "skin" | "system" | "light" | "dark";
const theme = pref<ThemePref>("cortex.ui.theme", ["skin", "system", "light", "dark"]);
export const useThemePref = theme.use;
export function setThemePref(value: ThemePref): void {
  theme.set(value);
  applyUiStyle();
}

/** Accent color; "skin" = Console vermilion, Desk graphite. */
export type Accent = "skin" | "graphite" | "vermilion" | "amber" | "blue" | "violet" | "green" | "pink";
const accent = pref<Accent>("cortex.ui.accent", ["skin", "graphite", "vermilion", "amber", "blue", "violet", "green", "pink"]);
export const useAccent = accent.use;
export function setAccent(value: Accent): void {
  accent.set(value);
  applyUiStyle();
}

/** [light theme, dark theme] accent; text on it is white in light, near-black in dark (amber: always dark). */
export const ACCENTS: Record<Exclude<Accent, "skin">, { label: string; light: string; dark: string }> = {
  graphite: { label: "Graphite", light: "oklch(0.21 0.006 286)", dark: "oklch(0.93 0.004 286)" },
  vermilion: { label: "Vermilion", light: "oklch(0.6 0.23 30)", dark: "oklch(0.634 0.252 30.3)" },
  amber: { label: "Amber", light: "oklch(0.76 0.16 70)", dark: "oklch(0.79 0.16 72)" },
  blue: { label: "Blue", light: "oklch(0.55 0.2 258)", dark: "oklch(0.68 0.16 252)" },
  violet: { label: "Violet", light: "oklch(0.54 0.22 295)", dark: "oklch(0.68 0.18 295)" },
  green: { label: "Green", light: "oklch(0.56 0.15 155)", dark: "oklch(0.74 0.16 155)" },
  pink: { label: "Pink", light: "oklch(0.6 0.21 355)", dark: "oklch(0.72 0.17 355)" },
};

const darkQuery = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

export function resolvedTheme(skin: UiStyle = savedUiStyle(), value: ThemePref = theme.get()): "light" | "dark" {
  if (value === "light" || value === "dark") return value;
  if (value === "system") return darkQuery?.matches === false ? "light" : "dark";
  return skin === "desk" ? "light" : "dark";
}

/** Resolved light/dark, re-rendering on pref, skin or macOS appearance changes. */
const themeListeners = new Set<() => void>();
export function useResolvedTheme(): "light" | "dark" {
  return useSyncExternalStore(
    (listener) => {
      themeListeners.add(listener);
      return () => void themeListeners.delete(listener);
    },
    () => resolvedTheme(),
  );
}

/** Call before the first render (main.tsx, capture-main.tsx) so the wrong skin never flashes. */
export function applyUiStyle(value: UiStyle = savedUiStyle()): void {
  const root = document.documentElement;
  root.dataset.ui = value;
  const mode = resolvedTheme(value);
  root.dataset.theme = mode;
  const size = textSize.get();
  if (size === "auto") root.style.removeProperty("--editor-size");
  else root.style.setProperty("--editor-size", `${size}px`);
  const picked = accent.get();
  const name = picked === "skin" ? (value === "desk" ? "graphite" : "vermilion") : picked;
  root.style.setProperty("--accent", ACCENTS[name][mode]);
  root.style.setProperty("--accent-text", mode === "dark" || name === "amber" ? "oklch(0.16 0 0)" : "oklch(1 0 0)");
  for (const listener of themeListeners) listener();
}

// macOS appearance changes, and prefs changed in the other window (main ⇄ capture).
darkQuery?.addEventListener("change", () => applyUiStyle());
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key?.startsWith("cortex.ui.")) applyUiStyle();
  });
}

export function setUiStyle(value: UiStyle): void {
  style.set(value); // First: applyUiStyle notifies theme subscribers, which read the saved skin.
  applyUiStyle(value);
}

/** Console sidebar: labels + projects, icons only, or gone. */
export type SidebarMode = "expanded" | "icons" | "hidden";
const sidebar = pref<SidebarMode>("cortex.ui.sidebar", ["expanded", "icons", "hidden"]);

export const useSidebarMode = sidebar.use;
export const setSidebarMode = sidebar.set;

/** `⌘\` and the command-bar button: hide, or bring it back expanded. */
export function toggleSidebar(): void {
  sidebar.set(sidebar.get() === "hidden" ? "expanded" : "hidden");
}

/** Sidebar "Projects" group: listed, or folded down to just the open project. */
export const sidebarProjects = pref("cortex.sidebar.projects", ["open", "closed"] as const);

/** Notes view layout, remembered between launches. */
export const notesDensity = pref("cortex.notes.density", ["detailed", "compact"] as const);
export const notesGrouping = pref("cortex.notes.group", ["date", "project", "type", "none"] as const);
export const notesInspector = pref("cortex.notes.inspector", ["open", "closed"] as const);
export const notesList = pref("cortex.notes.list", ["shown", "hidden"] as const);
/** Review: one big card at a time (quick triage) or a queue list beside the detail. */
export const reviewLayout = pref("cortex.review.layout", ["cards", "list"] as const);
export const mapFilters = pref("cortex.map.filters", ["shown", "hidden"] as const);
/** Map: project islands, projects only, a grid of project blocks, or one note and its neighbours. */
export type MapMode = "islands" | "overview" | "lanes" | "focus";
export const mapMode = pref<MapMode>("cortex.map.mode", ["islands", "overview", "lanes", "focus"]);
