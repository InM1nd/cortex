import { Feather } from "@expo/vector-icons";
import { Text, View } from "react-native";
import { projectColor, useProjectStyles, type ProjectStyle } from "../lib/projectStyle";
import { mix } from "../theme";
import { useTheme } from "../state/uiStyle";
import type { IconName } from "./ui";

/** Mac's 24 project line icons, mapped to the closest Feather glyph. */
export const PROJECT_ICONS: readonly { name: string; feather: IconName }[] = [
  { name: "folder", feather: "folder" },
  { name: "briefcase", feather: "briefcase" },
  { name: "book", feather: "book" },
  { name: "bulb", feather: "zap" },
  { name: "rocket", feather: "navigation" },
  { name: "target", feather: "target" },
  { name: "flask", feather: "sliders" },
  { name: "pen", feather: "edit-3" },
  { name: "code", feather: "code" },
  { name: "terminal", feather: "terminal" },
  { name: "cpu", feather: "cpu" },
  { name: "mac", feather: "monitor" },
  { name: "phone", feather: "smartphone" },
  { name: "globe", feather: "globe" },
  { name: "lock", feather: "lock" },
  { name: "chart", feather: "bar-chart-2" },
  { name: "home", feather: "home" },
  { name: "users", feather: "users" },
  { name: "heart", feather: "heart" },
  { name: "star", feather: "star" },
  { name: "flame", feather: "activity" },
  { name: "music", feather: "music" },
  { name: "plane", feather: "send" },
  { name: "board", feather: "columns" },
];

const FEATHER_BY_NAME = new Map(PROJECT_ICONS.map((icon) => [icon.name, icon.feather]));

/** `i:cpu` -> Feather name; emoji and unknown names -> undefined. */
export function iconFor(icon: string | undefined): IconName | undefined {
  return icon?.startsWith("i:") ? FEATHER_BY_NAME.get(icon.slice(2)) : undefined;
}

/**
 * A project's mark: line icon tinted with the project color, an emoji, or a 7px color dot.
 * `style`/`color` override the saved mark (editor previews).
 */
export function ProjectGlyph({
  projectKey,
  size = 14,
  style,
  color,
}: {
  projectKey: string | null;
  size?: number;
  style?: ProjectStyle;
  color?: string;
}) {
  const styles = useProjectStyles();
  const mark = style ?? (projectKey ? styles[projectKey] : undefined);
  const tint = color ?? projectColor(projectKey, styles);
  const feather = iconFor(mark?.icon);
  if (feather) return <Feather name={feather} size={size} color={tint} />;
  if (mark?.icon && !mark.icon.startsWith("i:")) {
    return (
      <Text style={{ fontSize: size, lineHeight: size + 3, textAlign: "center", minWidth: size + 2 }} accessibilityElementsHidden>
        {mark.icon}
      </Text>
    );
  }
  const dot = Math.max(6, Math.round(size / 2));
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: tint }} />
    </View>
  );
}

/** Soft tinted rounded tile around a ProjectGlyph (Settings, editor header). */
export function ProjectTile({
  projectKey,
  size = 32,
  style,
  color,
}: {
  projectKey: string | null;
  size?: number;
  style?: ProjectStyle;
  color?: string;
}) {
  const styles = useProjectStyles();
  const { colors } = useTheme();
  const tint = color ?? projectColor(projectKey, styles);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        backgroundColor: mix(tint, colors.surface, 0.2),
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <ProjectGlyph projectKey={projectKey} size={Math.round(size * 0.5)} {...(style ? { style } : {})} color={tint} />
    </View>
  );
}
