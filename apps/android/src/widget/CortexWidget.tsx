import { FlexWidget, TextWidget } from "react-native-android-widget";
import { WIDGET } from "./widgetTheme";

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
        borderRadius: 10,
        backgroundColor: primary ? WIDGET.primary : WIDGET.raised,
        marginHorizontal: 3,
      }}
    >
      <TextWidget text={glyph} style={{ fontSize: 15, color: primary ? WIDGET.primaryText : WIDGET.muted }} />
      <TextWidget text={`  ${label}`} style={{ fontSize: 15, fontWeight: "600", color: primary ? WIDGET.primaryText : WIDGET.text }} />
    </FlexWidget>
  );
}

/** 4x1 Bazalt widget: two big tap targets straight into capture. */
export function CortexWidget() {
  return (
    <FlexWidget
      style={{
        height: "match_parent",
        width: "match_parent",
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: WIDGET.bg,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: WIDGET.border,
        padding: 5,
      }}
    >
      <WidgetButton label="Voice" glyph="●" uri="cortex://capture?mode=voice" primary />
      <WidgetButton label="Text" glyph="✎" uri="cortex://capture?mode=text" />
    </FlexWidget>
  );
}
