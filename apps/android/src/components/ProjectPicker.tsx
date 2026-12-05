import { useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import { projectLabel } from "../labels";
import type { ProjectRow } from "../lib/notes";
import { errorMessage } from "../lib/outboxSync";
import { useWorkspace } from "../state/workspace";
import { colors, font, radius, space } from "../theme";
import { Button, Chip, ErrorText, Field } from "./ui";

/** Modal to create a project; `key` is usually a repo key like `github.com/me/repo`. New projects appear app-wide. */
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
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <Text style={font.heading}>New project</Text>
          <Field
            label="Key"
            hint="github.com/owner/repo or a short name"
            value={key}
            onChangeText={setKey}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
          />
          <Field label="Title" value={title} onChangeText={setTitle} placeholder="How it shows in the Feed" />
          {error ? <ErrorText>{error}</ErrorText> : null}
          <View style={styles.row}>
            <Button label="Cancel" variant="ghost" style={styles.flex} onPress={onClose} />
            <Button label="Add" variant="primary" style={styles.flex} busy={busy} disabled={!key.trim()} onPress={() => void submit()} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** Horizontal project chips with "no project" and an inline "+ Add project". */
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
        <Chip label="No project" selected={value === null} onPress={() => onChange(null)} />
        {projects.map((project) => (
          <Chip key={project.key} label={projectLabel(project.key)} selected={value === project.key} onPress={() => onChange(project.key)} />
        ))}
        {value !== null && !projects.some((p) => p.key === value) ? <Chip label={`${projectLabel(value)} ?`} selected /> : null}
        <Chip label="+ Add project" color={colors.accent} onPress={() => setAdding(true)} />
      </ScrollView>
      <AddProjectModal
        visible={adding}
        onClose={() => setAdding(false)}
        onCreated={(project) => onChange(project.key)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.7)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.xl,
    gap: space.md,
    borderTopWidth: 1,
    borderColor: colors.border,
  },
  row: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  chips: { gap: space.sm, paddingVertical: 2 },
});
