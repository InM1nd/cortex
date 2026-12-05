import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, utf8ByteLength } from "@cortex/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Markdown } from "../../src/components/Markdown";
import { Badge, Button, Card, Empty, ErrorText, Field, SectionTitle } from "../../src/components/ui";
import { formatBytes, formatDate, noteTypeLabel, projectLabel, promotionLabel } from "../../src/labels";
import { parseTags } from "../../src/lib/accept";
import { cacheNoteDetail, getCachedNote } from "../../src/lib/db";
import { downloadAndOpen } from "../../src/lib/files";
import {
  createPromotion,
  fetchNoteDetail,
  loadPromotionTargets,
  openAttachmentUrl,
  updateNote,
  type NoteDetail,
  type NoteRow,
} from "../../src/lib/notes";
import { errorMessage } from "../../src/lib/outboxSync";
import type { PromotionTargets } from "../../src/lib/promotion";
import { useApp, useClient } from "../../src/state/app";
import { useWorkspace } from "../../src/state/workspace";
import { colors, font, radius, space } from "../../src/theme";

export default function NoteScreen() {
  const { id, promote } = useLocalSearchParams<{ id: string; promote?: string }>();
  const client = useClient();
  const { online } = useApp();
  const { notesVersion, bumpNotesVersion } = useWorkspace();
  const router = useRouter();
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [cached, setCached] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [promoting, setPromoting] = useState(promote === "1");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const insets = useSafeAreaInsets();

  const load = useCallback(async () => {
    try {
      if (!online) throw new Error("offline");
      const fresh = await fetchNoteDetail(client, id);
      setDetail(fresh);
      setCached(false);
      setError(null);
      void cacheNoteDetail(fresh);
    } catch (e) {
      const local = await getCachedNote(id);
      if (local) {
        setDetail(local);
        setCached(true);
      } else {
        setError(online ? errorMessage(e) : "Offline, and this note is not cached");
      }
    }
  }, [client, id, online]);

  // Reload on realtime/local changes (`notesVersion`) and when `online` flips (via `load`), never over an open edit.
  const editingRef = useRef(editing);
  editingRef.current = editing;
  useEffect(() => {
    if (!editingRef.current) void load();
  }, [load, notesVersion]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const save = async (patch: Partial<Pick<NoteRow, "title" | "summary" | "body_md" | "tags" | "status">>) => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await updateNote(client, detail.note.id, detail.note.version, patch);
      if (!updated) {
        setError("This note was changed on another device. The latest version is loaded; please redo your edit.");
        await load();
        return;
      }
      const next = { ...detail, note: updated };
      setDetail(next);
      void cacheNoteDetail(next);
      setEditing(false);
      bumpNotesVersion();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!detail) {
    return <View style={styles.root}>{error ? <Empty title="Could not open" hint={error} /> : null}</View>;
  }
  const { note } = detail;
  const archived = note.status === "archived";

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ title: projectLabel(note.project_key) }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} enabled={!editing} onRefresh={() => void refresh()} tintColor={colors.accent} />
        }
      >
        {cached ? <Text style={font.small}>Offline: showing a saved copy</Text> : null}
        {error ? <ErrorText>{error}</ErrorText> : null}

        {editing ? (
          <EditForm note={note} busy={busy} onCancel={() => setEditing(false)} onSave={(patch) => void save(patch)} />
        ) : (
          <>
            <Text style={font.title} selectable>
              {note.stale ? "⚠ " : ""}
              {note.title}
            </Text>
            <View style={styles.badges}>
              <Badge label={noteTypeLabel[note.type]} color={colors.accent} />
              <Badge label={projectLabel(note.project_key)} />
              {archived ? <Badge label="Archived" color={colors.textFaint} /> : null}
              <Text style={font.small}>~{note.token_estimate} tok · v{note.version}</Text>
            </View>
            {note.summary ? <Text style={[font.body, { color: colors.textMuted }]}>{note.summary}</Text> : null}
            {note.tags.length > 0 ? <Text style={[font.small, { color: colors.accent }]}>{note.tags.map((t) => `#${t}`).join("  ")}</Text> : null}
            <Card>
              <Markdown source={note.body_md || "_Empty_"} />
            </Card>
          </>
        )}

        {note.source.repo_key || note.source.path ? (
          <>
            <SectionTitle>Source</SectionTitle>
            <Text style={font.mono} selectable>
              {[note.source.repo_key, note.source.path, note.source.symbol, note.source.commit?.slice(0, 10)]
                .filter(Boolean)
                .join("\n")}
            </Text>
          </>
        ) : null}

        {detail.attachments.length > 0 ? (
          <>
            <SectionTitle>Attachments</SectionTitle>
            {detail.attachments.map((attachment) => (
              <Pressable
                key={attachment.id}
                accessibilityRole="button"
                style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
                onPress={() => {
                  void (async () => {
                    try {
                      const url = await openAttachmentUrl(client, attachment.storage_path);
                      await downloadAndOpen(url, attachment.filename).catch(() => Linking.openURL(url));
                    } catch (e) {
                      setError(errorMessage(e));
                    }
                  })();
                }}
              >
                <Text style={font.heading}>📎 {attachment.filename}</Text>
                <Text style={font.small}>
                  {formatBytes(attachment.bytes)} · {attachment.status === "ready" ? "ready" : attachment.status}
                </Text>
                {attachment.summary ? <Text style={[font.small, { fontSize: 14 }]}>{attachment.summary}</Text> : null}
                {attachment.error ? <ErrorText>{attachment.error}</ErrorText> : null}
              </Pressable>
            ))}
          </>
        ) : null}

        {detail.links.length > 0 ? (
          <>
            <SectionTitle>Links</SectionTitle>
            {detail.links.map((link) => (
              <Pressable
                key={`${link.id}-${link.kind}-${link.direction}`}
                accessibilityRole="link"
                style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
                onPress={() => router.push({ pathname: "/note/[id]", params: { id: link.id } })}
              >
                <Text style={font.body}>
                  {link.direction === "out" ? "→" : "←"} {link.title}
                </Text>
                <Text style={font.small}>{link.kind}</Text>
              </Pressable>
            ))}
          </>
        ) : null}

        {detail.promotions.length > 0 ? (
          <>
            <SectionTitle>On the Tandem board</SectionTitle>
            {detail.promotions.map((promotion) => {
              const label = promotionLabel[promotion.status];
              return (
                <View key={promotion.id} style={styles.badges}>
                  <Badge label={label.text} color={label.color} />
                  <Text style={font.small}>
                    {promotion.environment_key}
                    {promotion.card_status ? ` · ${promotion.card_status}` : ""}
                  </Text>
                  {promotion.error ? <ErrorText>{promotion.error}</ErrorText> : null}
                </View>
              );
            })}
          </>
        ) : null}
      </ScrollView>

      {!editing ? (
        <View style={[styles.dock, { paddingBottom: space.lg + insets.bottom }]}>
          <Button label="Edit" style={styles.flex} disabled={cached} onPress={() => setEditing(true)} />
          <Button
            label={archived ? "Restore" : "Archive"}
            style={styles.flex}
            disabled={cached}
            busy={busy}
            accessibilityLabel={archived ? "Restore from archive" : "Archive note"}
            onPress={() => void save({ status: archived ? "active" : "archived" })}
          />
          <Button label="Add to board" variant="primary" style={styles.flex} disabled={cached} onPress={() => setPromoting(true)} />
        </View>
      ) : null}

      <PromoteModal
        visible={promoting}
        note={note}
        onClose={() => setPromoting(false)}
        onCreated={() => {
          setPromoting(false);
          void load();
          bumpNotesVersion();
        }}
      />
    </View>
  );
}

function EditForm({
  note,
  busy,
  onCancel,
  onSave,
}: {
  note: NoteRow;
  busy: boolean;
  onCancel: () => void;
  onSave: (patch: Pick<NoteRow, "title" | "summary" | "body_md" | "tags">) => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [summary, setSummary] = useState(note.summary);
  const [body, setBody] = useState(note.body_md);
  const [tags, setTags] = useState(note.tags.join(", "));
  const summaryChars = Array.from(summary).length;
  const bodyBytes = utf8ByteLength(body);
  const invalid = !title.trim() || summaryChars > MAX_SUMMARY_CHARS || bodyBytes > MAX_NOTE_BYTES;

  return (
    <View style={{ gap: space.md }}>
      <Field label="Title" value={title} onChangeText={setTitle} />
      <Field
        label="Summary"
        hint={`${summaryChars}/${MAX_SUMMARY_CHARS}`}
        error={summaryChars > MAX_SUMMARY_CHARS}
        value={summary}
        onChangeText={setSummary}
        multiline
        style={{ minHeight: 64 }}
      />
      <Field label="Tags" value={tags} onChangeText={setTags} autoCapitalize="none" />
      <Field
        label="Body (Markdown)"
        hint={`${bodyBytes}/${MAX_NOTE_BYTES} B`}
        error={bodyBytes > MAX_NOTE_BYTES}
        value={body}
        onChangeText={setBody}
        multiline
        style={{ minHeight: 240, fontFamily: "monospace", fontSize: 14 }}
      />
      <View style={styles.inlineRow}>
        <Button label="Cancel" variant="ghost" style={styles.flex} onPress={onCancel} />
        <Button
          label="Save"
          variant="primary"
          style={styles.flex}
          busy={busy}
          disabled={invalid}
          onPress={() => onSave({ title: title.trim(), summary: summary.trim(), body_md: body, tags: parseTags(tags) })}
        />
      </View>
    </View>
  );
}

function PromoteModal({
  visible,
  note,
  onClose,
  onCreated,
}: {
  visible: boolean;
  note: NoteRow;
  onClose: () => void;
  onCreated: () => void;
}) {
  const client = useClient();
  const [targets, setTargets] = useState<PromotionTargets | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setTargets(null);
    setError(null);
    loadPromotionTargets(client, note.project_key).then(setTargets, (e: unknown) => setError(errorMessage(e)));
  }, [visible, client, note.project_key]);

  const send = async (environmentKey: string) => {
    setBusy(environmentKey);
    try {
      await createPromotion(client, note, environmentKey);
      onCreated();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <Text style={font.heading}>Add to Tandem board</Text>
          <Text style={font.small}>Project: {projectLabel(note.project_key)}</Text>
          {targets === null && !error ? <Text style={font.small}>Loading…</Text> : null}
          {targets?.kind === "no-project" ? (
            <Text style={font.body}>
              This note has no project with a repository. Assign a project (not "Shared") to send a card to the board.
            </Text>
          ) : null}
          {targets?.kind === "not-synced" ? (
            <Text style={font.body}>
              No Tandem connector has reported this repository yet. Open the project in Tandem on the right machine; the
              environment will appear here after it syncs.
            </Text>
          ) : null}
          {targets?.kind === "ok"
            ? targets.environments.map((env) => (
                <Button
                  key={env.environment_key}
                  label={`${env.label ?? env.environment_key}${env.last_seen ? ` · ${formatDate(env.last_seen)}` : ""}`}
                  busy={busy === env.environment_key}
                  onPress={() => void send(env.environment_key)}
                />
              ))
            : null}
          {error ? <ErrorText>{error}</ErrorText> : null}
          <Button label="Close" variant="ghost" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  badges: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm },
  row: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    gap: 2,
  },
  dock: {
    flexDirection: "row",
    gap: space.sm,
    padding: space.lg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  inlineRow: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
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
});
