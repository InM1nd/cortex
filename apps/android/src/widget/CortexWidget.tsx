import { FlexWidget, TextWidget } from "react-native-android-widget";

const BG = "#0B0D10";
const BUTTON = "#1C2027";
const ACCENT = "#7CC4FF";
const TEXT = "#F2F4F7";

function WidgetButton({ label, glyph, uri, primary }: { label: string; glyph: string; uri: string; primary?: boolean }) {
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri }}
      accessibilityLabel={label}
      style={{
        flex: 1,
        height: "match_parent",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 16,
        backgroundColor: primary ? ACCENT : BUTTON,
        marginHorizontal: 4,
      }}
    >
      <TextWidget text={glyph} style={{ fontSize: 20, color: primary ? BG : ACCENT }} />
      <TextWidget
        text={`  ${label}`}
        style={{ fontSize: 16, fontWeight: "600", color: primary ? BG : TEXT }}
      />
    </FlexWidget>
  );
}

/** 4x1 dark widget: two big tap targets straight into capture. */
export function CortexWidget() {
  return (
    <FlexWidget
      style={{
        height: "match_parent",
        width: "match_parent",
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: BG,
        borderRadius: 22,
        padding: 6,
      }}
    >
      <WidgetButton label="Микрофон" glyph="●" uri="cortex://capture?mode=voice" primary />
      <WidgetButton label="Текст" glyph="✎" uri="cortex://capture?mode=text" />
    </FlexWidget>
  );
}
