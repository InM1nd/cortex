import { Feather } from "@expo/vector-icons";
import { useState, type ComponentProps, type ReactNode } from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { frameRectStyle } from "../dev/frameRect";
import { makeStyles, useTheme } from "../state/uiStyle";
import { cardRadius, monoFamily, radius, space, touch, type Palette } from "../theme";

export type IconName = ComponentProps<typeof Feather>["name"];

export function Icon({ name, size = 16, color }: { name: IconName; size?: number; color?: string }) {
  const { colors } = useTheme();
  return <Feather name={name} size={size} color={color ?? colors.textMuted} />;
}

type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

function buttonText(colors: Palette, variant: ButtonVariant): TextStyle {
  switch (variant) {
    case "primary":
      return { color: colors.accentText, fontWeight: "600" };
    case "secondary":
      return { color: colors.text, fontWeight: "500" };
    case "danger":
      return { color: colors.danger, fontWeight: "500" };
    case "ghost":
      return { color: colors.textMuted, fontWeight: "500" };
  }
}

export function Button({
  label,
  onPress,
  variant = "secondary",
  size = "md",
  icon,
  disabled = false,
  busy = false,
  style,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: "sm" | "md";
  icon?: IconName;
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const buttonStyles = useButtonStyles();
  const inactive = disabled || busy;
  // A disabled primary drops to a neutral raised fill: dimmed vermilion reads as muddy brown.
  const mutedPrimary = variant === "primary" && disabled && !busy;
  const text = mutedPrimary ? { color: colors.textFaint, fontWeight: "600" as const } : buttonText(colors, variant);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        size === "sm" && styles.buttonSm,
        buttonStyles[variant],
        pressed && (variant === "primary" ? styles.primaryPressed : styles.pressed),
        inactive && (mutedPrimary ? styles.primaryDisabled : styles.disabled),
        style,
      ]}
    >
      {icon ? <Feather name={icon} size={size === "sm" ? 14 : 15} color={text.color as string} /> : null}
      <Text style={[styles.buttonText, size === "sm" && styles.buttonTextSm, text]} numberOfLines={1}>
        {busy ? "…" : label}
      </Text>
    </Pressable>
  );
}

/** Square icon-only button for toolbars and headers. */
export function IconButton({
  icon,
  onPress,
  accessibilityLabel,
  color,
  size = 34,
}: {
  icon: IconName;
  onPress: () => void;
  accessibilityLabel: string;
  color?: string;
  size?: number;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [styles.iconButton, { width: size, height: size }, pressed && { backgroundColor: colors.overlay }]}
    >
      <Feather name={icon} size={16} color={color ?? colors.textMuted} />
    </Pressable>
  );
}

export function Dot({ color, size = 7 }: { color: string; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

export function Chip({
  label,
  selected = false,
  onPress,
  dotColor,
  icon,
  color,
  leading,
  onLongPress,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  dotColor?: string;
  icon?: IconName;
  /** Text color override for action chips ("+ Project"). */
  color?: string;
  /** Leading element (project glyph) instead of a dot. */
  leading?: ReactNode;
  onLongPress?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const textColor = selected ? colors.text : (color ?? colors.textMuted);
  const content = (
    <>
      {leading}
      {dotColor ? <Dot color={dotColor} /> : null}
      {icon ? <Feather name={icon} size={13} color={textColor} /> : null}
      <Text style={[styles.chipText, { color: textColor }]} numberOfLines={1}>
        {label}
      </Text>
    </>
  );
  if (!onPress) return <View style={[styles.chip, styles.chipStatic]}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      {...(onLongPress ? { onLongPress, delayLongPress: 350 } : {})}
      hitSlop={4}
      style={({ pressed }) => [styles.chip, selected && styles.chipSelected, pressed && { backgroundColor: colors.rowHover }]}
    >
      {content}
    </Pressable>
  );
}

export function Badge({ label, color, mono = false }: { label: string; color?: string; mono?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.badge}>
      <Text style={[styles.badgeText, mono && { fontFamily: monoFamily }, { color: color ?? colors.textMuted }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function CountBadge({ count }: { count: number }) {
  const styles = useStyles();
  return (
    <View style={styles.count}>
      <Text style={styles.countText}>{count > 99 ? "99+" : count}</Text>
    </View>
  );
}

export function Field({
  label,
  hint,
  error,
  style,
  mono = false,
  ...props
}: TextInputProps & { label?: string; hint?: string; error?: boolean; mono?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      {label !== undefined || hint !== undefined ? (
        <View style={styles.fieldHeader}>
          {label !== undefined ? <Text style={styles.fieldLabel}>{label}</Text> : <View />}
          {hint !== undefined ? <Text style={[styles.fieldHint, error && { color: colors.danger }]}>{hint}</Text> : null}
        </View>
      ) : null}
      <TextInput
        placeholderTextColor={colors.textFaint}
        selectionColor={colors.accent}
        {...props}
        onFocus={(event) => {
          setFocused(true);
          props.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          props.onBlur?.(event);
        }}
        style={[
          styles.input,
          props.multiline && styles.inputMultiline,
          mono && styles.inputMono,
          focused && { borderColor: colors.accent },
          error && { borderColor: colors.danger },
          style,
        ]}
      />
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  compact = false,
}: {
  options: readonly { value: T; label: string; icon?: IconName }[];
  value: T;
  onChange: (value: T) => void;
  compact?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={[styles.segmented, compact && styles.segmentedCompact]} accessibilityRole="tablist">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={[styles.segment, compact ? styles.segmentCompact : styles.segmentFill, selected && styles.segmentSelected]}
          >
            {option.icon ? <Feather name={option.icon} size={13} color={selected ? colors.text : colors.textMuted} /> : null}
            <Text style={[styles.segmentText, selected && { color: colors.text }]} numberOfLines={1}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Console property box: fixed mono keys on the left, values on the right. */
export function PropertyTable({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  return <View style={[styles.propertyTable, style]}>{children}</View>;
}

export function PropertyRow({ label, children }: { label: string; children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.propertyRow}>
      <Text style={styles.propertyKey}>{label}</Text>
      <View style={styles.propertyValue}>
        {typeof children === "string" ? <Text style={styles.propertyText}>{children}</Text> : children}
      </View>
    </View>
  );
}

/** Tags in Console amber mono. */
export function TagList({ tags }: { tags: readonly string[] }) {
  const { colors } = useTheme();
  const styles = useStyles();
  if (tags.length === 0) return <Text style={[styles.propertyText, { color: colors.textFaint }]}>—</Text>;
  return <Text style={styles.tags}>{tags.map((tag) => `#${tag}`).join("  ")}</Text>;
}

export function SettingsGroup({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.settingsGroup}>
      <View style={styles.settingsHeader}>
        <Text style={font.heading}>{title}</Text>
        {aside}
      </View>
      <View style={styles.settingsCard}>{children}</View>
    </View>
  );
}

export function SettingsRow({
  label,
  hint,
  children,
  first = false,
  stacked = false,
}: {
  label: string;
  hint?: string;
  children?: ReactNode;
  first?: boolean;
  /** Controls below the label instead of to its right (chip groups). */
  stacked?: boolean;
}) {
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={[styles.settingsRow, !first && styles.settingsDivider, stacked && { flexDirection: "column", alignItems: "stretch" }]}>
      <View style={stacked ? undefined : { flex: 1 }}>
        <Text style={styles.settingsLabel}>{label}</Text>
        {hint ? <Text style={font.small}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/** Mono uppercase section label. */
export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.sectionRow}>
      <Text style={styles.section}>{children}</Text>
      {aside}
    </View>
  );
}

export function Empty({ title, hint, icon = "inbox" }: { title: string; hint?: string; icon?: IconName }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      <Feather name={icon} size={22} color={colors.textFaint} />
      <Text style={styles.emptyTitle}>{title}</Text>
      {hint !== undefined ? <Text style={styles.emptyHint}>{hint}</Text> : null}
    </View>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <Text style={styles.error}>{children}</Text>;
}

/** Bottom sheet; in the browser preview it is confined to the phone frame. */
export function Sheet({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: ReactNode }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <View style={[styles.backdrop, frameRectStyle()]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <View style={[styles.sheet, { paddingBottom: space.xl + insets.bottom }]}>{children}</View>
      </View>
    </Modal>
  );
}

/** Plain menu row: Feather icon, label, accent checkmark when selected. */
export function OptionRow({
  label,
  icon,
  selected,
  onPress,
  leading,
  count,
}: {
  label: string;
  icon?: IconName;
  selected: boolean;
  onPress: () => void;
  leading?: ReactNode;
  count?: number;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.rowHover }]}
    >
      {leading ?? (icon ? <Feather name={icon} size={15} color={selected ? colors.text : colors.textMuted} /> : null)}
      <Text style={[styles.optionText, selected && { color: colors.text, fontWeight: "600" }]}>{label}</Text>
      {count !== undefined ? <Text style={styles.optionCount}>{count}</Text> : null}
      {selected ? <Feather name="check" size={16} color={colors.accent} /> : null}
    </Pressable>
  );
}

const useButtonStyles = makeStyles((colors) => ({
  primary: { backgroundColor: colors.accent, borderColor: "transparent" },
  secondary: { backgroundColor: colors.surfaceRaised, borderColor: colors.input },
  danger: { backgroundColor: colors.surfaceRaised, borderColor: colors.input },
  ghost: { backgroundColor: "transparent", borderColor: "transparent" },
}));

const useStyles = makeStyles((colors, font) => ({
  button: {
    minHeight: touch,
    paddingHorizontal: 14,
    borderRadius: colors.skin === "desk" ? radius.pill : radius.sm,
    borderWidth: 1,
    flexDirection: "row",
    gap: 7,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonSm: { minHeight: 34, paddingHorizontal: 11, gap: 6 },
  buttonText: { fontSize: 14.5 },
  buttonTextSm: { fontSize: 13 },
  pressed: { backgroundColor: colors.overlay },
  primaryPressed: { backgroundColor: colors.accentHover },
  disabled: { opacity: 0.4 },
  primaryDisabled: { backgroundColor: colors.surfaceRaised, borderColor: colors.input },
  iconButton: { alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
  chip: {
    minHeight: 32,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: "transparent",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  chipStatic: { minHeight: 26 },
  chipSelected: { backgroundColor: colors.surfaceRaised, borderColor: colors.accent },
  chipText: { fontSize: 13, fontWeight: "500" },
  badge: {
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    paddingHorizontal: 8,
    paddingVertical: 2,
    maxWidth: 200,
  },
  badgeText: { fontSize: 11, fontWeight: "500" },
  count: {
    minWidth: 18,
    height: 18,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  countText: { color: colors.accentText, fontSize: 11, fontWeight: "700", fontFamily: monoFamily, fontVariant: ["tabular-nums"] },
  field: { gap: 6 },
  fieldHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  fieldLabel: { fontSize: 12.5, fontWeight: "500", color: colors.textSoft },
  fieldHint: { ...font.monoSm },
  input: {
    minHeight: touch,
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: radius.sm,
    backgroundColor: colors.input,
    color: colors.text,
    fontSize: 14.5,
    paddingHorizontal: space.md,
    paddingVertical: 10,
  },
  inputMultiline: { minHeight: 88, textAlignVertical: "top" },
  inputMono: { fontFamily: monoFamily, fontSize: 13, lineHeight: 19 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: cardRadius(colors),
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: space.sm,
  },
  segmented: {
    flexDirection: "row",
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
    padding: 2,
  },
  segmentedCompact: { flexGrow: 0, flexShrink: 0, flexBasis: "auto" },
  segment: { flexDirection: "row", gap: 6, minHeight: 34, paddingHorizontal: 10, alignItems: "center", justifyContent: "center", borderRadius: radius.xs },
  // Never on compact: in a content-sized row Yoga on Android collapses `flex: 1` labels to zero width.
  segmentFill: { flex: 1 },
  segmentCompact: { minHeight: 28 },
  segmentSelected: { backgroundColor: colors.overlay, borderWidth: 1, borderColor: colors.border },
  segmentText: { fontSize: 13, fontWeight: "500", color: colors.textMuted },
  propertyTable: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    gap: 5,
  },
  propertyRow: { flexDirection: "row", alignItems: "flex-start", minHeight: 19 },
  propertyKey: { ...font.monoSm, width: 74, lineHeight: 19 },
  propertyValue: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, minHeight: 19 },
  propertyText: { flexShrink: 1, fontSize: 13, lineHeight: 19, color: colors.textSoft },
  tags: { flexShrink: 1, fontFamily: monoFamily, fontSize: 12, lineHeight: 19, color: colors.warning },
  settingsGroup: { gap: space.sm },
  settingsHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 2 },
  settingsCard: {
    backgroundColor: colors.surface,
    borderRadius: colors.skin === "desk" ? 18 : radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
  },
  settingsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: 14,
    paddingVertical: space.md,
  },
  settingsDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  settingsLabel: { fontSize: colors.skin === "desk" ? 15 : 14, color: colors.text, marginBottom: 2 },
  sectionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: space.sm },
  section: { ...font.monoSm, textTransform: "uppercase", letterSpacing: 0.8 },
  empty: { alignItems: "center", gap: space.sm, paddingVertical: 56, paddingHorizontal: space.xxl },
  emptyTitle: { fontSize: 16, fontWeight: "600", color: colors.text, marginTop: space.xs },
  emptyHint: { fontSize: 13, lineHeight: 18, color: colors.textMuted, textAlign: "center" },
  error: { color: colors.danger, fontSize: 13, lineHeight: 18 },
  backdrop: { flex: 1, backgroundColor: colors.theme === "dark" ? "rgba(0,0,0,0.72)" : "rgba(24,24,27,0.32)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.overlay,
    borderTopLeftRadius: colors.skin === "desk" ? 20 : radius.lg,
    borderTopRightRadius: colors.skin === "desk" ? 20 : radius.lg,
    padding: space.xl,
    gap: space.md,
    borderTopWidth: 1,
    borderColor: colors.input,
  },
  option: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingHorizontal: 4, borderRadius: radius.sm },
  optionText: { flex: 1, fontSize: 14.5, color: colors.textSoft },
  optionCount: { fontFamily: monoFamily, fontSize: 12, color: colors.textFaint, fontVariant: ["tabular-nums"] },
}));
