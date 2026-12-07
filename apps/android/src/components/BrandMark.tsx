import { Image, Text, View } from "react-native";
import { useTheme } from "../state/uiStyle";
import { monoFamily } from "../theme";

// Metro asset module (a number on native, a URI on web); TS has no .png module types here.
const appIcon = require("../../assets/icon.png") as number;

/** The app icon itself (same artwork as the launcher and the Mac app's brand mark), clipped to a rounded tile. */
export function CortexMonogram({ size = 22 }: { size?: number }) {
  return (
    <Image
      source={appIcon}
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.24) }}
    />
  );
}

/** Header brand: monogram + "Cortex", optionally followed by the current section ("Cortex / Review"). */
export function BrandMark({ section }: { section?: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }} accessibilityRole="header">
      <CortexMonogram />
      <Text style={{ fontSize: 15.5, fontWeight: "700", letterSpacing: -0.2, color: colors.chromeText }}>Cortex</Text>
      {section ? (
        <>
          <Text style={{ fontFamily: monoFamily, fontSize: 13, color: colors.textFaint }}>/</Text>
          <Text style={{ fontSize: 14.5, fontWeight: "500", color: colors.chromeMuted }}>{section}</Text>
        </>
      ) : null}
    </View>
  );
}
