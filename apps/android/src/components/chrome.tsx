import { View } from "react-native";
import { colors } from "../theme";

/** Pure black chrome with a 1px hairline, shared by the stack and tab headers. */
function ChromeHeaderBackground() {
  return <View style={{ flex: 1, backgroundColor: colors.chrome, borderBottomWidth: 1, borderBottomColor: colors.surfaceRaised }} />;
}

export const chromeHeader = {
  headerBackground: ChromeHeaderBackground,
  headerTintColor: colors.chromeText,
  headerTitleStyle: { fontSize: 15, fontWeight: "600" as const, color: colors.chromeText },
  headerShadowVisible: false,
};
