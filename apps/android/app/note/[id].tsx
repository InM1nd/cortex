import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, utf8ByteLength } from "@cortex/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Markdown } from "../../src/components/Markdown";
import { Badge, Button, Card, Empty, ErrorText, Field, SectionTitle } from "../../src/components/ui";
import { formatBytes, noteTypeLabel, projectLabel, promotionLabel } from "../../src/labels";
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
import { colors, font, radius, space } from "../../src/theme";

export default function NoteScreen() {
  const { id, promote } = useLocalSearchParams<{ id: string; promote?: string }>();
  const client = useClient();
  const { online } = useApp();
  const router = useRouter();
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [cached, setCached] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [promoting, setPromoting] = useState(promote === "1");
  const [busy, setBusy] = useState(false);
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
        setError(online ? errorMessage(e) : "Офлайн, и заметки нет в кэше");
      }
    }
  }, [client, id, online]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Partial<Pick<NoteRow, "title" | "summary" | "body_md" | "tags" | "status">>) => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await updateNote(client, detail.note.id, detail.note.version, patch);
      if (!updated) {
        setError("Заметку изменили на другом устройстве. Загружена свежая версия — повторите правку.");
        await load();
        return;
      }
      const next = { ...detail, note: updated };
      setDetail(next);
      void cacheNoteDetail(next);
      setEditing(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!detail) {
    return <View style={styles.root}>{error ? <Empty title="Не удалось открыть" hint={error} /> : null}</View>;
  }
  const { note } = detail;
  const archived = note.status === "archived";

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ title: projectLabel(note.project_key) }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {cached ? <Text style={font.small}>Офлайн: показана сохранённая копия</Text> : null}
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
              {archived ? <Badge label="Архив" color={colors.textFaint} /> : null}
              <Text style={font.small}>~{note.token_estimate} tok · v{note.version}</Text>
            </View>
            {note.summary ? <Text style={[font.body, { color: colors.textMuted }]}>{note.summary}</Text> : null}
            {note.tags.length > 0 ? <Text style={[font.small, { color: colors.accent }]}>{note.tags.map((t) => `#${t}`).join("  ")}</Text> : null}
            <Card>
              <Markdown source={note.body_md || "_Пусто_"} />
            </Card>
          </>
        )}

        {note.source.repo_key || note.source.path ? (
          <>
            <SectionTitle>Источник</SectionTitle>
            <Text style={font.mono} selectable>
              {[note.source.repo_key, note.source.path, note.source.symbol, note.source.commit?.slice(0, 10)]
                .filter(Boolean)
                .join("\n")}
            </Text>
          </>
        ) : null}

        {detail.attachments.length > 0 ? (
          <>
            <SectionTitle>Вложения</SectionTitle>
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
                  {formatBytes(attachment.bytes)} · {attachment.status === "ready" ? "готово" : attachment.status}
                </Text>
                {attachment.summary ? <Text style={[font.small, { fontSize: 14 }]}>{attachment.summary}</Text> : null}
                {attachment.error ? <ErrorText>{attachment.error}</ErrorText> : null}
              </Pressable>
            ))}
          </>
        ) : null}

        {detail.links.length > 0 ? (
          <>
            <SectionTitle>Связи</SectionTitle>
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
            <SectionTitle>На доске Tandem</SectionTitle>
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
          <Button label="Изменить" style={styles.flex} disabled={cached} onPress={() => setEditing(true)} />
          <Button
            label={archived ? "Вернуть" : "В архив"}
            style={styles.flex}
            disabled={cached}
            busy={busy}
            accessibilityLabel={archived ? "Вернуть из архива" : "Архивировать"}
            onPress={() => void save({ status: archived ? "active" : "archived" })}
          />
          <Button label="На доску" variant="primary" style={styles.flex} disabled={cached} onPress={() => setPromoting(true)} />
        </View>
      ) : null}

      <PromoteModal
        visible={promoting}
        note={note}
        onClose={() => setPromoting(false)}
        onCreated={() => {
          setPromoting(false);
          void load();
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
      <Field label="Заголовок" value={title} onChangeText={setTitle} />
      <Field
        label="Саммари"
        hint={`${summaryChars}/${MAX_SUMMARY_CHARS}`}
        error={summaryChars > MAX_SUMMARY_CHARS}
        value={summary}
        onChangeText={setSummary}
        multiline
        style={{ minHeight: 64 }}
      />
      <Field label="Теги" value={tags} onChangeText={setTags} autoCapitalize="none" />
      <Field
        label="Текст (Markdown)"
        hint={`${bodyBytes}/${MAX_NOTE_BYTES} B`}
        error={bodyBytes > MAX_NOTE_BYTES}
        value={body}
        onChangeText={setBody}
        multiline
        style={{ minHeight: 240, fontFamily: "monospace", fontSize: 14 }}
      />
      <View style={styles.inlineRow}>
        <Button label="Отмена" variant="ghost" style={styles.flex} onPress={onCancel} />
        <Button
          label="Сохранить"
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
          <Text style={font.heading}>На доску Tandem</Text>
          <Text style={font.small}>Проект: {projectLabel(note.project_key)}</Text>
          {targets === null && !error ? <Text style={font.small}>Загрузка…</Text> : null}
          {targets?.kind === "no-project" ? (
            <Text style={font.body}>
              У заметки нет проекта с репозиторием. Назначьте проект (не «Общее»), чтобы отправить карточку на доску.
            </Text>
          ) : null}
          {targets?.kind === "not-synced" ? (
            <Text style={font.body}>
              Ни один Tandem-коннектор ещё не сообщил, что держит этот репозиторий. Откройте проект в Tandem на нужной машине —
              окружение появится здесь после синхронизации.
            </Text>
          ) : null}
          {targets?.kind === "ok"
            ? targets.environments.map((env) => (
                <Button
                  key={env.environment_key}
                  label={`${env.label ?? env.environment_key}${env.last_seen ? ` · ${new Date(env.last_seen).toLocaleDateString("ru-RU")}` : ""}`}
                  busy={busy === env.environment_key}
                  onPress={() => void send(env.environment_key)}
                />
              ))
            : null}
          {error ? <ErrorText>{error}</ErrorText> : null}
          <Button label="Закрыть" variant="ghost" onPress={onClose} />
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
