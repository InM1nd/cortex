import { Platform } from "react-native";

/**
 * Bazalt palette (Console skin), sRGB conversions of the Mac app's OKLCH tokens.
 * Neutral graphite canvas, pure black chrome, one vermilion accent reserved for the single
 * primary action, the active indicator, unread counts and recording. No animated repaints.
 */
export const colors = {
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
  accent: "#FF1B00",
  accentHover: "#FF351E",
  accentText: "#000000",
  accentSurface: "#590F07",
  selection: "#343A47",
  success: "#52CD86",
  warning: "#FE9A00",
  warningSurface: "#312108",
  danger: "#FB414A",
  dangerSurface: "#301214",
  record: "#FF1B00",
} as const;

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

export const font = {
  title: { fontSize: 21, fontWeight: "700", lineHeight: 27, letterSpacing: -0.3, color: colors.text },
  heading: { fontSize: 15, fontWeight: "600", lineHeight: 20, color: colors.text },
  body: { fontSize: 14.5, lineHeight: 21, color: colors.text },
  bodySoft: { fontSize: 14, lineHeight: 20, color: colors.textSoft },
  small: { fontSize: 12.5, lineHeight: 17, color: colors.textMuted },
  mono: { fontSize: 12, fontFamily: monoFamily, color: colors.textMuted, fontVariant: ["tabular-nums"] },
  monoSm: { fontSize: 11, fontFamily: monoFamily, color: colors.textFaint, fontVariant: ["tabular-nums"] },
} as const;
