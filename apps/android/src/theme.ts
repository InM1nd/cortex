/** Dark-first tokens. High contrast, 48dp+ touch targets, no animated repaints. */
export const colors = {
  bg: "#0B0D10",
  surface: "#14171C",
  surfaceRaised: "#1C2027",
  border: "#2A2F38",
  text: "#F2F4F7",
  textMuted: "#A0A7B4",
  textFaint: "#6B7280",
  accent: "#7CC4FF",
  accentText: "#06121D",
  record: "#FF5A5F",
  success: "#4ADE80",
  warning: "#FBBF24",
  danger: "#F87171",
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export const radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;

/** Minimum touch target (Material: 48dp). */
export const touch = 48;

export const font = {
  title: { fontSize: 22, fontWeight: "700", color: colors.text },
  heading: { fontSize: 17, fontWeight: "600", color: colors.text },
  body: { fontSize: 16, lineHeight: 23, color: colors.text },
  small: { fontSize: 13, color: colors.textMuted },
  mono: { fontFamily: "monospace", fontSize: 14, color: colors.text },
} as const;
