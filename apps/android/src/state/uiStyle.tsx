import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { StyleSheet, useColorScheme, type ImageStyle, type TextStyle, type ViewStyle } from "react-native";
import { secureStore } from "../lib/secureStore";
import {
  buildFonts,
  buildPalette,
  DEFAULT_UI_STYLE,
  parseUiStyle,
  resolveAccent,
  resolveTheme,
  type AccentName,
  type Fonts,
  type Palette,
  type ResolvedTheme,
  type UiStyle,
} from "../theme";

export const UI_STYLE_KEY = "cortex.ui.style";

interface UiStyleValue extends UiStyle {
  resolvedTheme: ResolvedTheme;
  accentName: AccentName;
  colors: Palette;
  font: Fonts;
  setUiStyle(patch: Partial<UiStyle>): void;
}

const fallback = buildPalette("dark", "vermilion");
const UiStyleContext = createContext<UiStyleValue>({
  ...DEFAULT_UI_STYLE,
  resolvedTheme: "dark",
  accentName: "vermilion",
  colors: fallback,
  font: buildFonts(fallback),
  setUiStyle: () => undefined,
});

const fontCache = new WeakMap<Palette, Fonts>();

/** Theme, accent and view preferences; persisted on this device, applied live everywhere. */
export function UiStyleProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [style, setStyle] = useState<UiStyle | null>(null);

  useEffect(() => {
    void secureStore
      .getItemAsync(UI_STYLE_KEY)
      .catch(() => null)
      .then((raw) => setStyle(parseUiStyle(raw)));
  }, []);

  const setUiStyle = useCallback((patch: Partial<UiStyle>) => {
    setStyle((current) => {
      const next = { ...(current ?? DEFAULT_UI_STYLE), ...patch };
      void secureStore.setItemAsync(UI_STYLE_KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  }, []);

  const value = useMemo<UiStyleValue>(() => {
    const prefs = style ?? DEFAULT_UI_STYLE;
    const resolvedTheme = resolveTheme(prefs.theme, system, prefs.skin);
    const accentName = resolveAccent(prefs.accent, prefs.skin);
    const colors = buildPalette(resolvedTheme, accentName, prefs.skin);
    let font = fontCache.get(colors);
    if (!font) {
      font = buildFonts(colors);
      fontCache.set(colors, font);
    }
    return { ...prefs, resolvedTheme, accentName, colors, font, setUiStyle };
  }, [style, system, setUiStyle]);

  // Hold the first frame until the stored theme is known: no dark flash for light users.
  if (style === null) return null;
  return <UiStyleContext.Provider value={value}>{children}</UiStyleContext.Provider>;
}

export function useTheme(): UiStyleValue {
  return useContext(UiStyleContext);
}

type NamedStyles = Record<string, ViewStyle | TextStyle | ImageStyle>;

/** `const useStyles = makeStyles((c, font) => ({...}))`: one StyleSheet per palette, rebuilt on theme/accent change. */
export function makeStyles<S extends NamedStyles>(factory: (c: Palette, font: Fonts) => S & NamedStyles) {
  const cache = new WeakMap<Palette, Readonly<S>>();
  return function useStyles(): Readonly<S> {
    const { colors, font } = useTheme();
    const hit = cache.get(colors);
    if (hit) return hit;
    const styles = StyleSheet.create(factory(colors, font));
    cache.set(colors, styles);
    return styles;
  };
}
