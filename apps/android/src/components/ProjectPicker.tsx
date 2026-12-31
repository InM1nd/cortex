import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { projectDisplayName } from "@cortex/core";
import type { ProjectRow } from "../lib/notes";
import { errorMessage } from "../lib/outboxSync";
import { useWorkspace } from "../state/workspace";
import { useTheme } from "../state/uiStyle";
import { space } from "../theme";
import { ProjectGlyph } from "./ProjectGlyph";
import { Button, Chip, ErrorText, Field, Sheet } from "./ui";
import { HorizontalScroll } from "./HorizontalScroll";

/** Sheet to create a project; `key` is usually a repo key like `github.com/me/repo`. New projects appear app-wide. */
export function AddProjectModal({
  visible,
  onClose,
  onCreated,
  initial,
  onAdd,
}: {
  visible: boolean;
  onClose: () => void;
  onCreated?: (project: ProjectRow) => void;
  /** Prefilled values, read on mount: render the sheet only while it is open. */
  initial?: { key: string; title: string };
  /** Replaces the plain workspace insert, e.g. to also move waiting notes. */
  onAdd?: (key: string, title: string) => Promise<ProjectRow>;
}) {
  const { addProject } = useWorkspace();
  const { font } = useTheme();
  const [key, setKey] = useState(initial?.key ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const project = await (onAdd ?? addProject)(key, title);
      setKey("");
      setTitle("");
      onCreated?.(project);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={onClose}>
      <Text style={font.heading}>New project</Text>
      <Field
        label="Key"
        hint="github.com/owner/repo"
        value={key}
        onChangeText={setKey}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        mono
      />
      <Field label="Title" value={title} onChangeText={setTitle} placeholder="How it shows in Notes" />
      {error ? <ErrorText>{error}</ErrorText> : null}
      <View style={styles.row}>
        <Button label="Cancel" variant="ghost" style={styles.flex} onPress={onClose} />
        <Button label="Add project" variant="primary" style={styles.flex} busy={busy} disabled={!key.trim()} onPress={() => void submit()} />
      </View>
    </Sheet>
  );
}

/** Horizontal project chips with project glyphs, "No project" and an inline "+ Project". */
export function ProjectPicker({
  projects,
  value,
  onChange,
}: {
  projects: readonly ProjectRow[];
  value: string | null;
  onChange: (key: string | null) => void;
}) {
  const [adding, setAdding] = useState(false);
  const { colors } = useTheme();
  return (
    <>
      <HorizontalScroll contentContainerStyle={styles.chips}>
        <Chip label="No project" leading={<ProjectGlyph projectKey={null} size={12} />} selected={value === null} onPress={() => onChange(null)} />
        {projects.map((project) => (
          <Chip
            key={project.key}
            label={projectDisplayName(project.key, project.title)}
            leading={<ProjectGlyph projectKey={project.key} size={13} />}
            selected={value === project.key}
            onPress={() => onChange(project.key)}
          />
        ))}
        {value !== null && !projects.some((p) => p.key === value) ? (
          <Chip label={`${projectDisplayName(value)} ?`} leading={<ProjectGlyph projectKey={value} size={13} />} selected />
        ) : null}
        <Chip label="Project" icon="plus" color={colors.textSoft} onPress={() => setAdding(true)} />
      </HorizontalScroll>
      <AddProjectModal visible={adding} onClose={() => setAdding(false)} onCreated={(project) => onChange(project.key)} />
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  chips: { gap: 6, paddingVertical: 2 },
});
