import { Text, View } from "react-native";
import { useTheme } from "../state/uiStyle";
import { monoFamily } from "../theme";

/** Geometric Cortex monogram: an open accent ring (C) around a core dot, on a chrome tile. */
export function CortexMonogram({ size = 22 }: { size?: number }) {
  const { colors } = useTheme();
  const ring = Math.round(size * 0.62);
  const stroke = Math.max(2, Math.round(size * 0.11));
  const core = Math.max(3, Math.round(size * 0.18));
  return (
    <View
      accessibilityElementsHidden
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.27),
        backgroundColor: colors.text,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View
        style={{
          width: ring,
          height: ring,
          borderRadius: ring / 2,
          borderWidth: stroke,
          borderColor: colors.bg,
          borderRightColor: "transparent",
          transform: [{ rotate: "-45deg" }],
          position: "absolute",
        }}
      />
      <View style={{ width: core, height: core, borderRadius: core / 2, backgroundColor: colors.accent }} />
    </View>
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
