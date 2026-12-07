import { useMemo } from "react";
import { View } from "react-native";
import { useTheme } from "../state/uiStyle";

/** Chrome header options (pure black in dark, soft gray in light) with a 1px hairline, shared by the stack and tab headers. */
export function useChromeHeader() {
  const { colors } = useTheme();
  return useMemo(
    () => ({
      headerBackground: () => (
        <View style={{ flex: 1, backgroundColor: colors.chrome, borderBottomWidth: 1, borderBottomColor: colors.border }} />
      ),
      headerTintColor: colors.chromeText,
      headerTitleStyle: { fontSize: 15, fontWeight: "600" as const, color: colors.chromeText },
      headerShadowVisible: false,
    }),
    [colors],
  );
}
