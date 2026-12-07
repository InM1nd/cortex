import { NoteTypeSchema, projectDisplayName, SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { noteTypeLabel } from "../labels";
import { NO_PROJECT_FILTER, type ProjectRow } from "../lib/notes";
import { makeStyles, useTheme } from "../state/uiStyle";
import { monoFamily, radius, space } from "../theme";
import { ProjectGlyph } from "./ProjectGlyph";
import { Button, Field, Icon, OptionRow, Sheet } from "./ui";

/** Past this many projects the sheet gets a search field. */
const SEARCH_THRESHOLD = 8;

/**
 * Compact project filter: one pill with the current selection; tap opens a sheet with All, Shared and
 * the projects. `value` null = All, `NO_PROJECT_FILTER` = notes without a project.
 */
export function ProjectFilter({
  projects,
  value,
  onChange,
  onAdd,
}: {
  projects: readonly ProjectRow[];
  value: string | null;
  onChange: (value: string | null) => void;
  onAdd?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const title = (p: ProjectRow) => projectDisplayName(p.key, p.title);
  const named = projects.filter((p) => p.key !== SHARED_PROJECT_KEY);
  const needle = query.trim().toLowerCase();
  const matches = needle ? named.filter((p) => `${title(p)} ${p.key}`.toLowerCase().includes(needle)) : named;
  const current = projects.find((p) => p.key === value);
  const label =
    value === null ? "All projects" : value === NO_PROJECT_FILTER ? "No project" : projectDisplayName(value, current?.title);

  const pick = (next: string | null) => {
    onChange(next);
    setOpen(false);
    setQuery("");
  };
  const glyph = (key: string | null) => <ProjectGlyph projectKey={key} size={14} />;

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Project filter: ${label}`}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.pill, value !== null && styles.pillActive, pressed && { backgroundColor: colors.rowHover }]}
      >
        {value === null ? <Icon name="folder" size={13} color={colors.textMuted} /> : glyph(value === NO_PROJECT_FILTER ? null : value)}
        <Text style={styles.pillText} numberOfLines={1}>
          {label}
        </Text>
        <Icon name="chevron-down" size={14} color={colors.textMuted} />
      </Pressable>
      <Sheet
        visible={open}
        onClose={() => {
          setOpen(false);
          setQuery("");
        }}
      >
        <Text style={styles.sheetTitle}>PROJECT</Text>
        {named.length > SEARCH_THRESHOLD ? (
          <Field value={query} onChangeText={setQuery} placeholder="Find a project" autoCapitalize="none" autoCorrect={false} accessibilityLabel="Find a project" />
        ) : null}
        <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 2 }} keyboardShouldPersistTaps="handled">
          {needle ? null : (
            <>
              <OptionRow label="All projects" icon="folder" selected={value === null} onPress={() => pick(null)} />
              <OptionRow label="Shared" leading={glyph(SHARED_PROJECT_KEY)} selected={value === SHARED_PROJECT_KEY} onPress={() => pick(SHARED_PROJECT_KEY)} />
              {value === NO_PROJECT_FILTER ? <OptionRow label="No project" leading={glyph(null)} selected onPress={() => pick(null)} /> : null}
            </>
          )}
          {matches.map((p) => (
            <OptionRow key={p.key} label={title(p)} leading={glyph(p.key)} selected={value === p.key} onPress={() => pick(p.key)} />
          ))}
          {needle && matches.length === 0 ? <Text style={styles.empty}>No matching project</Text> : null}
        </ScrollView>
        {onAdd ? (
          <View style={styles.footer}>
            <Button
              label="New project"
              icon="plus"
              size="sm"
              onPress={() => {
                setOpen(false);
                onAdd();
              }}
            />
          </View>
        ) : null}
      </Sheet>
    </>
  );
}

/** Note type filter, same pill + sheet as the project filter; `counts` per type in the current list. */
export function TypeFilter({
  value,
  onChange,
  counts,
}: {
  value: NoteType | null;
  onChange: (value: NoteType | null) => void;
  counts: ReadonlyMap<NoteType, number>;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const label = value === null ? "Any type" : noteTypeLabel[value];
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const pick = (next: NoteType | null) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Type filter: ${label}`}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.pill, value !== null && styles.pillActive, pressed && { backgroundColor: colors.rowHover }]}
      >
        <Icon name="tag" size={13} color={colors.textMuted} />
        <Text style={styles.pillText} numberOfLines={1}>
          {label}
        </Text>
        <Icon name="chevron-down" size={14} color={colors.textMuted} />
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)}>
        <Text style={styles.sheetTitle}>TYPE</Text>
        <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 2 }}>
          <OptionRow label="Any type" count={total} selected={value === null} onPress={() => pick(null)} />
          {NoteTypeSchema.options.map((t) => (
            <OptionRow key={t} label={noteTypeLabel[t]} count={counts.get(t) ?? 0} selected={value === t} onPress={() => pick(t)} />
          ))}
        </ScrollView>
      </Sheet>
    </>
  );
}

const useStyles = makeStyles((colors) => ({
  pill: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 34,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  pillActive: { borderColor: colors.accent },
  pillText: { flexShrink: 1, fontSize: 13.5, fontWeight: "500", color: colors.text },
  sheetTitle: { fontFamily: monoFamily, fontSize: 10.5, letterSpacing: 1, color: colors.textFaint },
  empty: { fontSize: 13, color: colors.textMuted, paddingVertical: space.md, paddingHorizontal: 4 },
  footer: { flexDirection: "row", borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.md },
}));
