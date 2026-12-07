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
  theme: ThemePref;
  accent: Accent;
  reviewLayout: ReviewLayout;
  notesDensity: NotesDensity;
  notesGrouping: NotesGrouping;
}

export const DEFAULT_UI_STYLE: UiStyle = {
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
    theme: oneOf(["skin", "system", "light", "dark"], data.theme, d.theme),
    accent: oneOf(["skin", ...ACCENT_NAMES], data.accent, d.accent),
    reviewLayout: oneOf(["cards", "list"], data.reviewLayout, d.reviewLayout),
    notesDensity: oneOf(["detailed", "compact"], data.notesDensity, d.notesDensity),
    notesGrouping: oneOf(["date", "project", "type", "none"], data.notesGrouping, d.notesGrouping),
  };
}

/** "skin" is the Console default (dark); "system" follows the OS. */
export function resolveTheme(pref: ThemePref, system: "light" | "dark" | null | undefined): ResolvedTheme {
  if (pref === "light" || pref === "dark") return pref;
  if (pref === "system") return system === "light" ? "light" : "dark";
  return "dark";
}

export function resolveAccent(accent: Accent): AccentName {
  return accent === "skin" ? "vermilion" : accent;
}

const hex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0").toUpperCase();

/** Straight sRGB mix of `#RRGGBB` colors: `t` of `top` over `base`. */
export function mix(top: string, base: string, t: number): string {
  const channel = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => hex(channel(top, i) * t + channel(base, i) * (1 - t))).join("")}`;
}

export type Palette = typeof DARK & { accent: string; accentHover: string; accentText: string; accentSurface: string };

const paletteCache = new Map<string, Palette>();

/** Stable object per (theme, accent), so memoized styles keyed on it stay cached. */
export function buildPalette(theme: ResolvedTheme, accentName: AccentName): Palette {
  const cacheKey = `${theme}:${accentName}`;
  const cached = paletteCache.get(cacheKey);
  if (cached) return cached;
  const base = theme === "dark" ? DARK : LIGHT;
  const accent = ACCENTS[accentName][theme];
  const palette: Palette = {
    ...base,
    accent,
    accentHover: theme === "dark" ? mix("#FFFFFF", accent, 0.12) : mix("#000000", accent, 0.1),
    accentText: theme === "dark" || accentName === "amber" ? "#101010" : "#FFFFFF",
    // Flat tint over the surface (no alpha): reads the same on every background, no hue shift.
    accentSurface: mix(accent, base.surface, theme === "dark" ? 0.2 : 0.12),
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

export function buildFonts(c: Palette) {
  return {
    title: { fontSize: 21, fontWeight: "700", lineHeight: 27, letterSpacing: -0.3, color: c.text },
    heading: { fontSize: 15, fontWeight: "600", lineHeight: 20, color: c.text },
    body: { fontSize: 14.5, lineHeight: 21, color: c.text },
    bodySoft: { fontSize: 14, lineHeight: 20, color: c.textSoft },
    small: { fontSize: 12.5, lineHeight: 17, color: c.textMuted },
    mono: { fontSize: 12, fontFamily: monoFamily, color: c.textMuted, fontVariant: ["tabular-nums"] },
    monoSm: { fontSize: 11, fontFamily: monoFamily, color: c.textFaint, fontVariant: ["tabular-nums"] },
  } as const;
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
