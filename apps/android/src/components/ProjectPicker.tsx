import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { projectColor, projectLabel } from "../labels";
import type { ProjectRow } from "../lib/notes";
import { errorMessage } from "../lib/outboxSync";
import { useWorkspace } from "../state/workspace";
import { colors, font, space } from "../theme";
import { Button, Chip, ErrorText, Field, Sheet } from "./ui";

/** Sheet to create a project; `key` is usually a repo key like `github.com/me/repo`. New projects appear app-wide. */
export function AddProjectModal({
  visible,
  onClose,
  onCreated,
}: {
  visible: boolean;
  onClose: () => void;
  onCreated?: (project: ProjectRow) => void;
}) {
  const { addProject } = useWorkspace();
  const [key, setKey] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const project = await addProject(key, title);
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

/** Horizontal project chips with hue dots, "No project" and an inline "+ Project". */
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
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        <Chip label="No project" dotColor={projectColor(null)} selected={value === null} onPress={() => onChange(null)} />
        {projects.map((project) => (
          <Chip
            key={project.key}
            label={projectLabel(project.key)}
            dotColor={projectColor(project.key)}
            selected={value === project.key}
            onPress={() => onChange(project.key)}
          />
        ))}
        {value !== null && !projects.some((p) => p.key === value) ? (
          <Chip label={`${projectLabel(value)} ?`} dotColor={projectColor(value)} selected />
        ) : null}
        <Chip label="Project" icon="plus" color={colors.textSoft} onPress={() => setAdding(true)} />
      </ScrollView>
      <AddProjectModal visible={adding} onClose={() => setAdding(false)} onCreated={(project) => onChange(project.key)} />
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  chips: { gap: 6, paddingVertical: 2 },
});
