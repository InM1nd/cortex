import { TRASH_RETENTION_DAYS, trashDaysLeft } from "@cortex/core";
import { Stack } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { FlatList, RefreshControl, Text, View } from "react-native";
import { ProjectGlyph } from "../src/components/ProjectGlyph";
import { Button, Empty, ErrorText, Sheet } from "../src/components/ui";
import { noteTypeLabel, plural } from "../src/labels";
import { uncacheNotes } from "../src/lib/db";
import { deleteNotesForever, fetchTrash, setNoteTrashed, type TrashRow } from "../src/lib/notes";
import { errorMessage } from "../src/lib/outboxSync";
import { useApp, useClient } from "../src/state/app";
import { makeStyles, useTheme } from "../src/state/uiStyle";
import { useWorkspace } from "../src/state/workspace";
import { monoFamily, space } from "../src/theme";

/** Trashed notes, newest first: Restore, Delete forever, Empty trash. The server purges them after 30 days. */
export default function TrashScreen() {
  const client = useClient();
  const { online } = useApp();
  const { colors } = useTheme();
  const styles = useStyles();
  const { notesVersion, bumpNotesVersion, projectName } = useWorkspace();
  const [rows, setRows] = useState<TrashRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // One note ("Delete forever") or the whole list ("Empty trash") waiting for confirmation.
  const [confirm, setConfirm] = useState<{ rows: TrashRow[]; all: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      const trash = await fetchTrash(client);
      setRows(trash);
      setError(null);
      void uncacheNotes(trash.map((n) => n.id));
    } catch (e) {
      setError(online ? errorMessage(e) : "Offline: Trash needs a connection");
    }
  }, [client, online]);

  useEffect(() => {
    void load();
  }, [load, notesVersion]);

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
      bumpNotesVersion(); // reloads this list and the Notes tab
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const deleteForever = (list: TrashRow[]) => {
    setConfirm(null);
    void run("delete", () => deleteNotesForever(client, list.map((n) => n.id)));
  };

  const trash = rows ?? [];
  return (
    <View style={styles.root}>
      <Stack.Screen options={{ title: "Trash" }} />
      <FlatList
        data={trash}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: space.xl }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void (async () => (setRefreshing(true), await load(), setRefreshing(false)))()}
            tintColor={colors.accent}
          />
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={styles.hint}>Notes in Trash are deleted for good after {TRASH_RETENTION_DAYS} days.</Text>
            {error ? <ErrorText>{error}</ErrorText> : null}
            {trash.length > 0 ? (
              <Button
                label="Empty trash"
                icon="trash-2"
                variant="danger"
                size="sm"
                disabled={busy !== null}
                busy={busy === "delete"}
                onPress={() => setConfirm({ rows: trash, all: true })}
              />
            ) : null}
          </View>
        }
        ListEmptyComponent={rows ? <Empty icon="trash-2" title="Trash is empty" /> : undefined}
        renderItem={({ item }) => {
          const days = item.deleted_at ? trashDaysLeft(item.deleted_at) : TRASH_RETENTION_DAYS;
          return (
            <View style={styles.row}>
              <View style={styles.rowHead}>
                <ProjectGlyph projectKey={item.project_key} size={12} />
                <Text style={styles.title} numberOfLines={1}>
                  {item.title || "Untitled"}
                </Text>
              </View>
              <Text style={styles.meta} numberOfLines={1}>
                {projectName(item.project_key)} · {noteTypeLabel[item.type]}
                {item.status === "archived" ? " · archived" : ""} · {days === 0 ? "deletes today" : `deletes in ${plural(days, "day")}`}
              </Text>
              <View style={styles.actions}>
                <Button
                  label="Restore"
                  icon="rotate-ccw"
                  size="sm"
                  disabled={busy !== null}
                  busy={busy === item.id}
                  onPress={() => void run(item.id, () => setNoteTrashed(client, item.id, false))}
                />
                <Button label="Delete forever" variant="danger" size="sm" disabled={busy !== null} onPress={() => setConfirm({ rows: [item], all: false })} />
              </View>
            </View>
          );
        }}
      />
      <Sheet visible={confirm !== null} onClose={() => setConfirm(null)}>
        {confirm ? (
          <View style={styles.confirm}>
            <Text style={styles.confirmTitle}>{confirm.all ? "Empty trash?" : "Delete forever?"}</Text>
            <Text style={styles.confirmText}>
              {confirm.all
                ? `${plural(confirm.rows.length, "note")} and their files will be deleted. This can't be undone.`
                : `“${confirm.rows[0]?.title || "Untitled"}” and its files will be deleted. This can't be undone.`}
            </Text>
            <View style={styles.confirmActions}>
              <Button label="Cancel" onPress={() => setConfirm(null)} style={styles.flex} />
              <Button label="Delete forever" variant="danger" onPress={() => deleteForever(confirm.rows)} style={styles.flex} />
            </View>
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

const useStyles = makeStyles((colors, font) => ({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { gap: space.sm, padding: space.lg, paddingBottom: space.sm, alignItems: "flex-start" },
  hint: { fontSize: 13, color: colors.textMuted },
  row: { gap: 6, paddingVertical: 11, paddingHorizontal: space.lg, borderBottomWidth: 1, borderBottomColor: colors.hairline },
  rowHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, fontSize: colors.skin === "desk" ? 15.5 : 14, fontWeight: "500", color: colors.text },
  meta: { fontFamily: monoFamily, fontSize: 11, color: colors.textFaint, paddingLeft: 20 },
  actions: { flexDirection: "row", gap: space.sm, paddingLeft: 20 },
  flex: { flex: 1 },
  confirmActions: { flexDirection: "row", gap: space.sm },
  confirm: { gap: space.md, paddingBottom: space.md },
  confirmTitle: { ...font.heading },
  confirmText: { fontSize: 14, lineHeight: 20, color: colors.textMuted },
}));
