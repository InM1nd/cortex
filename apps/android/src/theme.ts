import { Platform } from "react-native";

/**
 * Console palettes, sRGB conversions of the Mac app's OKLCH tokens. Dark is Bazalt (the Console
 * default); light mirrors Mac `[data-theme="light"]`. One accent is reserved for the single primary
 * action, the active indicator, unread counts and recording. No animated repaints.
 */
const DARK = {
  chrome: "#000000",
  chromeText: "#F1F3F7",
  chromeMuted: "#A3A3A3",
  bg: "#0A0A0A",
  surface: "#111111",
  surfaceRaised: "#141414",
  overlay: "#191919",
  border: "#191919",
  hairline: "#0F0F0F",
  input: "#1E1E1E",
  rowHover: "#131313",
  rowActive: "#1A1B1B",
  quoteBg: "#0E0E0E",
  boxedBg: "#0D0D0D",
  text: "#F5F5F5",
  textSoft: "#CECECE",
  textMuted: "#818181",
  textFaint: "#555555",
  selection: "#343A47",
  success: "#52CD86",
  warning: "#FE9A00",
  warningSurface: "#312108",
  danger: "#FB414A",
  dangerSurface: "#301214",
  record: "#FF1B00",
};

const LIGHT: typeof DARK = {
  chrome: "#F4F4F6",
  chromeText: "#18181B",
  chromeMuted: "#3F3F43",
  bg: "#FAFAFB",
  surface: "#FFFFFF",
  surfaceRaised: "#F3F3F4",
  overlay: "#FFFFFF",
  border: "#E1E1E2",
  hairline: "#EDEDED",
  input: "#EEEEEF",
  rowHover: "#F4F4F5",
  rowActive: "#ECECEE",
  quoteBg: "#F6F6F6",
  boxedBg: "#F6F6F6",
  text: "#18181B",
  textSoft: "#3F3F43",
  textMuted: "#6B6B71",
  textFaint: "#98989D",
  selection: "#C7DDF9",
  success: "#009957",
  warning: "#CA7400",
  warningSurface: "#FFF2D8",
  danger: "#D72630",
  dangerSurface: "#FFEFEE",
  record: "#EA2413",
};

/**
 * Desk skin (Mac `[data-ui="desk"]`): white cards on a pale gray canvas in light, soft graphite in
 * dark, larger reading type and pill buttons. Only the tokens that differ from Console are listed.
 */
const DESK_LIGHT: typeof DARK = {
  ...LIGHT,
  chrome: "#FFFFFF",
  bg: "#ECECEE",
  surfaceRaised: "#F4F4F4",
  border: "#E4E4E5",
  hairline: "#EEEEEE",
  rowHover: "#F6F6F6",
  rowActive: "#EFEFF0",
};

const DESK_DARK: typeof DARK = {
  ...DARK,
  chrome: "#121215",
  chromeText: "#F1F1F4",
  chromeMuted: "#CACACD",
  bg: "#08080A",
  surface: "#121215",
  surfaceRaised: "#1A1A1C",
  overlay: "#18181B",
  border: "#222225",
  hairline: "#1C1C1F",
  input: "#1E1E20",
  rowHover: "#19191C",
  rowActive: "#202023",
  quoteBg: "#0D0D0F",
  boxedBg: "#0D0D0F",
  text: "#F1F1F4",
  textSoft: "#CACACD",
  textMuted: "#8B8B91",
  textFaint: "#5D5D62",
  selection: "#2E3D57",
};

/** Mac `UiStyle`: two skins over one component tree. Console is the default. */
export type Skin = "console" | "desk";
export const SKINS: readonly { value: Skin; label: string }[] = [
  { value: "console", label: "Console" },
  { value: "desk", label: "Desk" },
];

export type ThemePref = "skin" | "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";
export type AccentName = "graphite" | "vermilion" | "amber" | "blue" | "violet" | "green" | "pink";
export type Accent = "skin" | AccentName;
export type ReviewLayout = "cards" | "list";
export type NotesDensity = "detailed" | "compact";
export type NotesGrouping = "date" | "project" | "type" | "none";

export const THEME_PREFS: readonly { value: ThemePref; label: string }[] = [
  { value: "skin", label: "Default" },
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** Mac `ACCENTS`, light and dark variants. */
export const ACCENTS: Record<AccentName, { label: string; light: string; dark: string }> = {
  graphite: { label: "Graphite", light: "#18181B", dark: "#E7E7EA" },
  vermilion: { label: "Vermilion", light: "#EA2413", dark: "#FF1B00" },
  amber: { label: "Amber", light: "#F09C17", dark: "#F9A726" },
  blue: { label: "Blue", light: "#076BE3", dark: "#439BF7" },
  violet: { label: "Violet", light: "#7D43DD", dark: "#A27DFA" },
  green: { label: "Green", light: "#008B4F", dark: "#3EC87D" },
  pink: { label: "Pink", light: "#D83486", dark: "#F471AA" },
};
export const ACCENT_NAMES = Object.keys(ACCENTS) as AccentName[];

export interface UiStyle {
  skin: Skin;
  theme: ThemePref;
  accent: Accent;
  reviewLayout: ReviewLayout;
  notesDensity: NotesDensity;
  notesGrouping: NotesGrouping;
}

export const DEFAULT_UI_STYLE: UiStyle = {
  skin: "console",
  theme: "skin",
  accent: "skin",
  reviewLayout: "cards",
  notesDensity: "detailed",
  notesGrouping: "date",
};

const oneOf = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
  values.includes(value as T) ? (value as T) : fallback;

/** Stored JSON -> preferences; unknown or missing fields fall back to the defaults. */
export function parseUiStyle(raw: string | null): UiStyle {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object") data = parsed as Record<string, unknown>;
  } catch {
    // corrupt value: defaults
  }
  const d = DEFAULT_UI_STYLE;
  return {
    skin: oneOf(["console", "desk"], data.skin, d.skin),
    theme: oneOf(["skin", "system", "light", "dark"], data.theme, d.theme),
    accent: oneOf(["skin", ...ACCENT_NAMES], data.accent, d.accent),
    reviewLayout: oneOf(["cards", "list"], data.reviewLayout, d.reviewLayout),
    notesDensity: oneOf(["detailed", "compact"], data.notesDensity, d.notesDensity),
    notesGrouping: oneOf(["date", "project", "type", "none"], data.notesGrouping, d.notesGrouping),
  };
}

/** "skin" follows the skin (Console dark, Desk light); "system" follows the OS. */
export function resolveTheme(pref: ThemePref, system: "light" | "dark" | null | undefined, skin: Skin = "console"): ResolvedTheme {
  if (pref === "light" || pref === "dark") return pref;
  if (pref === "system") return system === "light" ? "light" : "dark";
  return skin === "desk" ? "light" : "dark";
}

/** "skin" = Console vermilion, Desk graphite (Mac `applyUiStyle`). */
export function resolveAccent(accent: Accent, skin: Skin = "console"): AccentName {
  if (accent !== "skin") return accent;
  return skin === "desk" ? "graphite" : "vermilion";
}

const hex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0").toUpperCase();

/** Straight sRGB mix of `#RRGGBB` colors: `t` of `top` over `base`. */
export function mix(top: string, base: string, t: number): string {
  const channel = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => hex(channel(top, i) * t + channel(base, i) * (1 - t))).join("")}`;
}

export type Palette = typeof DARK & {
  accent: string;
  accentHover: string;
  accentText: string;
  accentSurface: string;
  theme: ResolvedTheme;
  skin: Skin;
};

const paletteCache = new Map<string, Palette>();

/** Stable object per (theme, accent, skin), so memoized styles keyed on it stay cached. */
export function buildPalette(theme: ResolvedTheme, accentName: AccentName, skin: Skin = "console"): Palette {
  const cacheKey = `${skin}:${theme}:${accentName}`;
  const cached = paletteCache.get(cacheKey);
  if (cached) return cached;
  const base = skin === "desk" ? (theme === "dark" ? DESK_DARK : DESK_LIGHT) : theme === "dark" ? DARK : LIGHT;
  const accent = ACCENTS[accentName][theme];
  const palette: Palette = {
    ...base,
    accent,
    accentHover: theme === "dark" ? mix("#FFFFFF", accent, 0.12) : mix("#000000", accent, 0.1),
    accentText: theme === "dark" || accentName === "amber" ? "#101010" : "#FFFFFF",
    // Flat tint over the surface (no alpha): reads the same on every background, no hue shift.
    accentSurface: mix(accent, base.surface, theme === "dark" ? 0.2 : 0.12),
    theme,
    skin,
  };
  paletteCache.set(cacheKey, palette);
  return palette;
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 } as const;

export const radius = { xs: 6, sm: 8, md: 10, lg: 12, pill: 999 } as const;

/** Minimum touch target; primary dock actions use `touchLarge`. */
export const touch = 44;
export const touchLarge = 48;

export const monoFamily = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: 'ui-monospace, "SF Mono", Menlo, monospace',
});

/** Console type is dense; Desk is a reading skin (Mac body 13px vs 15px), so its text runs larger. */
export function buildFonts(c: Palette) {
  const desk = c.skin === "desk";
  return {
    title: { fontSize: desk ? 23 : 21, fontWeight: "700", lineHeight: desk ? 30 : 27, letterSpacing: -0.3, color: c.text },
    heading: { fontSize: desk ? 16.5 : 15, fontWeight: "600", lineHeight: desk ? 22 : 20, color: c.text },
    body: { fontSize: desk ? 16 : 14.5, lineHeight: desk ? 24 : 21, color: c.text },
    bodySoft: { fontSize: desk ? 15.5 : 14, lineHeight: desk ? 23 : 20, color: c.textSoft },
    small: { fontSize: desk ? 13.5 : 12.5, lineHeight: desk ? 19 : 17, color: c.textMuted },
    mono: { fontSize: desk ? 12.5 : 12, fontFamily: monoFamily, color: c.textMuted, fontVariant: ["tabular-nums"] },
    monoSm: { fontSize: desk ? 11.5 : 11, fontFamily: monoFamily, color: c.textFaint, fontVariant: ["tabular-nums"] },
  } as const;
}

/** Desk rounds cards and buttons like the Mac skin (16px cards, pill actions). */
export function cardRadius(c: Palette): number {
  return c.skin === "desk" ? 16 : radius.md;
}
export type Fonts = ReturnType<typeof buildFonts>;

/** Semantic tones used by labels; screens map them through the live palette. */
export type Tone = "muted" | "faint" | "soft" | "success" | "warning" | "danger";

export function toneColor(c: Palette, tone: Tone): string {
  switch (tone) {
    case "muted":
      return c.textMuted;
    case "faint":
      return c.textFaint;
    case "soft":
      return c.textSoft;
    default:
      return c[tone];
  }
}
