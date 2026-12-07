import { Feather } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { projectDisplayName } from "@cortex/core";
import type { ProjectRow } from "../lib/notes";
import { errorMessage } from "../lib/outboxSync";
import { autoHue, HUE_HEX, PROJECT_HUES, projectColor, setProjectStyle, useProjectStyles, type ProjectStyle } from "../lib/projectStyle";
import { makeStyles, useTheme } from "../state/uiStyle";
import { useWorkspace } from "../state/workspace";
import { monoFamily, radius, space } from "../theme";
import { PROJECT_ICONS, ProjectTile } from "./ProjectGlyph";
import { Button, ErrorText, Field, Segmented, Sheet } from "./ui";

type MarkKind = "dot" | "icon" | "emoji";

export const PRESET_EMOJI = ["📁", "💼", "🧠", "💡", "🛠️", "🚀", "📝", "📚", "🎯", "🧪", "🎨", "📱", "💻", "🌐", "🔒", "⚙️", "📈", "🗂️", "🏠", "✈️", "🎵", "❤️", "⭐", "🔥"] as const;

function kindOf(icon: string | undefined): MarkKind {
  if (!icon) return "dot";
  return icon.startsWith("i:") ? "icon" : "emoji";
}

/** Bottom sheet: rename (synced), plus this device's project mark (dot / line icon / emoji) and color. */
export function ProjectEditor({ project, onClose }: { project: ProjectRow | null; onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const saved = useProjectStyles();
  const { renameProject } = useWorkspace();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<MarkKind>("dot");
  const [icon, setIcon] = useState("i:folder");
  const [emoji, setEmoji] = useState<string>(PRESET_EMOJI[0]);
  const [hue, setHue] = useState<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = project?.key ?? null;

  // Reset the form each time a project opens.
  useEffect(() => {
    if (!project) return;
    const current = saved[project.key] ?? {};
    const currentKind = kindOf(current.icon);
    setTitle(projectDisplayName(project.key, project.title));
    setKind(currentKind);
    setIcon(currentKind === "icon" && current.icon ? current.icon : "i:folder");
    setEmoji(currentKind === "emoji" && current.icon ? current.icon : PRESET_EMOJI[0]);
    setHue(current.hue);
    setError(null);
    // Only on open: later style changes must not clobber the form.
  }, [project?.key]);

  const draft: ProjectStyle = {
    ...(kind === "icon" ? { icon } : kind === "emoji" && emoji.trim() ? { icon: emoji.trim() } : {}),
    ...(hue !== undefined ? { hue } : {}),
  };
  const tint = key ? projectColor(key, { [key]: draft }) : projectColor(null);

  const save = async () => {
    if (!project) return;
    setBusy(true);
    setError(null);
    try {
      const clean = title.trim();
      // Compare with the shown name: saving only an icon must not rename "github.com/x/y" behind the user's back.
      if (clean && clean !== projectDisplayName(project.key, project.title)) await renameProject(project.key, clean);
      await setProjectStyle(project.key, draft);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={project !== null} onClose={onClose}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <ProjectTile projectKey={key} size={40} style={draft} color={tint} />
          <View style={{ flex: 1 }}>
            <Text style={styles.heading} numberOfLines={1}>
              {title.trim() || projectDisplayName(key)}
            </Text>
            <Text style={styles.key} numberOfLines={1}>
              {key}
            </Text>
          </View>
        </View>

        <Field label="Name" value={title} onChangeText={setTitle} placeholder={projectDisplayName(key)} />

        <Text style={styles.label}>Mark</Text>
        <Segmented
          options={[
            { value: "dot", label: "Color dot" },
            { value: "icon", label: "Icon" },
            { value: "emoji", label: "Emoji" },
          ]}
          value={kind}
          onChange={setKind}
        />
        {kind === "icon" ? (
          <View style={styles.grid}>
            {PROJECT_ICONS.map((option) => {
              const value = `i:${option.name}`;
              const selected = icon === value;
              return (
                <Pressable
                  key={option.name}
                  accessibilityRole="radio"
                  accessibilityLabel={option.name}
                  accessibilityState={{ checked: selected }}
                  onPress={() => setIcon(value)}
                  style={[styles.cell, selected && { borderColor: tint, backgroundColor: colors.rowActive }]}
                >
                  <Feather name={option.feather} size={17} color={tint} />
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {kind === "emoji" ? (
          <>
            <View style={styles.grid}>
              {PRESET_EMOJI.map((value) => {
                const selected = emoji === value;
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityLabel={value}
                    accessibilityState={{ checked: selected }}
                    onPress={() => setEmoji(value)}
                    style={[styles.cell, selected && { borderColor: colors.accent, backgroundColor: colors.rowActive }]}
                  >
                    <Text style={styles.emoji}>{value}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Field
              label="Custom emoji"
              value={(PRESET_EMOJI as readonly string[]).includes(emoji) ? "" : emoji}
              onChangeText={(value) => setEmoji(Array.from(value.trim()).slice(0, 4).join(""))}
              placeholder="Type or paste one emoji"
            />
          </>
        ) : null}

        <Text style={styles.label}>Color</Text>
        <View style={styles.swatches}>
          <Swatch
            label="A"
            color={key ? (key === "_shared" ? projectColor("_shared") : (HUE_HEX[autoHue(key)] ?? colors.textMuted)) : colors.textMuted}
            selected={hue === undefined}
            accessibilityLabel="Automatic color"
            onPress={() => setHue(undefined)}
          />
          {PROJECT_HUES.map((value) => (
            <Swatch
              key={value}
              color={HUE_HEX[value] ?? colors.textMuted}
              selected={hue === value}
              accessibilityLabel={`Hue ${value}`}
              onPress={() => setHue(value)}
            />
          ))}
        </View>

        <Text style={styles.note}>
          Key <Text style={{ fontFamily: monoFamily }}>{key}</Text> stays the same. Icon and color are saved on this device.
        </Text>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <View style={styles.row}>
          <Button label="Cancel" variant="ghost" style={styles.flex} onPress={onClose} />
          <Button label="Save" variant="primary" style={styles.flex} busy={busy} disabled={!title.trim()} onPress={() => void save()} />
        </View>
      </ScrollView>
    </Sheet>
  );
}

/** Round color swatch with a selection ring; `label` draws a letter inside (the "A" automatic swatch). */
export function Swatch({
  color,
  selected,
  onPress,
  accessibilityLabel,
  label,
  size = 28,
}: {
  color: string;
  selected: boolean;
  onPress: () => void;
  accessibilityLabel: string;
  label?: string;
  size?: number;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      hitSlop={4}
      style={{
        width: size + 8,
        height: size + 8,
        borderRadius: (size + 8) / 2,
        borderWidth: 2,
        borderColor: selected ? colors.text : "transparent",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: label ? colors.surfaceRaised : color,
          borderWidth: label ? 1 : 0,
          borderColor: colors.border,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {label ? <Text style={{ fontFamily: monoFamily, fontSize: 12, fontWeight: "700", color }}>{label}</Text> : null}
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  scroll: { maxHeight: 600 },
  content: { gap: space.md, paddingBottom: space.xs },
  header: { flexDirection: "row", alignItems: "center", gap: space.md },
  heading: { fontSize: 16, fontWeight: "600", color: c.text },
  key: { fontFamily: monoFamily, fontSize: 11.5, color: c.textMuted, marginTop: 2 },
  label: { fontSize: 12.5, fontWeight: "500", color: c.textSoft, marginTop: space.xs },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  cell: {
    width: 44,
    height: 40,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  emoji: { fontSize: 19 },
  swatches: { flexDirection: "row", flexWrap: "wrap", gap: 2, alignItems: "center" },
  note: { fontSize: 12, lineHeight: 17, color: c.textMuted },
  row: { flexDirection: "row", gap: space.sm, marginTop: space.xs },
  flex: { flex: 1 },
}));
