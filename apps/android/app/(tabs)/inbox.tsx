import {
  MAX_NOTE_BYTES,
  MAX_SUMMARY_CHARS,
  NoteTypeSchema,
  TriageResultSchema,
  type CaptureStatus,
  type Tables,
} from "@cortex/core";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { FlatList, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { ProjectPicker } from "../../src/components/ProjectPicker";
import { Badge, Button, Card, Chip, Empty, ErrorText, Field, SectionTitle } from "../../src/components/ui";
import { captureStatusLabel, noteTypeLabel } from "../../src/labels";
import {
  acceptProposal,
  draftCounters,
  draftFromProposal,
  parseTags,
  validateDraft,
  type ProposalDraft,
} from "../../src/lib/accept";
import { supabaseAcceptApi, type ProjectRow } from "../../src/lib/notes";
import { errorMessage } from "../../src/lib/outboxSync";
import { useApp, useClient } from "../../src/state/app";
import { useProjects } from "../../src/state/useProjects";
import { colors, font, space } from "../../src/theme";

type CaptureRow = Pick<
  Tables<"captures">,
  "id" | "kind" | "source" | "raw_text" | "transcript" | "status" | "proposal" | "error" | "retry_count" | "created_at"
>;

const OPEN_STATUSES: CaptureStatus[] = ["queued", "transcribing", "triaging", "proposed", "failed"];

export default function InboxScreen() {
  const client = useClient();
  const { online } = useApp();
  const { projects, add: addProject } = useProjects();
  const [captures, setCaptures] = useState<CaptureRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, ProposalDraft[]>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: loadError } = await client
      .from("captures")
      .select("id, kind, source, raw_text, transcript, status, proposal, error, retry_count, created_at")
      .in("status", OPEN_STATUSES)
      .order("created_at", { ascending: false })
      .limit(50);
    if (loadError) {
      setError(online ? loadError.message : "Офлайн: Инбокс обновится, когда появится сеть");
      return;
    }
    setError(null);
    setCaptures(data);
  }, [client, online]);

  useEffect(() => {
    void load();
    const channel = client
      .channel("inbox-captures")
      .on("postgres_changes", { event: "*", schema: "public", table: "captures" }, () => void load())
      .subscribe();
    return () => {
      void client.removeChannel(channel);
    };
  }, [client, load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const draftsFor = (capture: CaptureRow): ProposalDraft[] | null => {
    if (drafts[capture.id]) return drafts[capture.id] ?? null;
    const parsed = TriageResultSchema.safeParse(capture.proposal);
    return parsed.success ? parsed.data.items.map(draftFromProposal) : null;
  };

  return (
    <FlatList
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={styles.list}
      data={captures}
      keyExtractor={(item) => item.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
      ListHeaderComponent={error ? <ErrorText>{error}</ErrorText> : undefined}
      ListEmptyComponent={<Empty title="Инбокс пуст" hint="Новые захваты появятся здесь после обработки" />}
      keyboardShouldPersistTaps="handled"
      renderItem={({ item }) => (
        <CaptureCard
          capture={item}
          drafts={draftsFor(item)}
          projects={projects}
          onProjectAdded={addProject}
          onDraftsChange={(next) => setDrafts((current) => ({ ...current, [item.id]: next }))}
          onDone={() => {
            setCaptures((current) => current.filter((c) => c.id !== item.id));
            void load();
          }}
        />
      )}
    />
  );
}

function CaptureCard({
  capture,
  drafts,
  projects,
  onProjectAdded,
  onDraftsChange,
  onDone,
}: {
  capture: CaptureRow;
  drafts: ProposalDraft[] | null;
  projects: readonly ProjectRow[];
  onProjectAdded: (project: ProjectRow) => void;
  onDraftsChange: (drafts: ProposalDraft[]) => void;
  onDone: () => void;
}) {
  const client = useClient();
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "promote" | "discard" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const status = captureStatusLabel[capture.status];
  const source = capture.transcript ?? capture.raw_text ?? (capture.kind === "audio" ? "🎙 Голосовая заметка" : "");

  const run = async (kind: NonNullable<typeof busy>, action: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const accept = (promote: boolean) =>
    run(promote ? "promote" : "accept", async () => {
      if (!drafts) return;
      const result = await acceptProposal(supabaseAcceptApi(client), capture.id, drafts);
      onDone();
      const first = result.noteIds[0];
      if (promote && first) router.push({ pathname: "/note/[id]", params: { id: first, promote: "1" } });
    });

  const discard = () =>
    run("discard", async () => {
      const { error: updateError } = await client.from("captures").update({ status: "discarded" }).eq("id", capture.id);
      if (updateError) throw new Error(updateError.message);
      onDone();
    });

  const retry = () =>
    run("retry", async () => {
      // Back to `queued` re-fires the DB webhook (captures_notify_requeue).
      const { error: updateError } = await client
        .from("captures")
        .update({ status: "queued", retry_count: 0, error: null })
        .eq("id", capture.id);
      if (updateError) throw new Error(updateError.message);
    });

  const updateDraft = (index: number, patch: Partial<ProposalDraft>) => {
    if (!drafts) return;
    onDraftsChange(drafts.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)));
  };

  return (
    <Card>
      <View style={styles.cardHeader}>
        <Badge label={status.text} color={status.color} />
        <Text style={font.small}>{new Date(capture.created_at).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}</Text>
      </View>
      {source ? (
        <Text style={[font.body, { color: colors.textMuted }]} numberOfLines={capture.status === "proposed" ? 3 : 6}>
          {source}
        </Text>
      ) : null}

      {capture.status === "failed" ? (
        <>
          <ErrorText>{capture.error ?? "Неизвестная ошибка"}</ErrorText>
          <View style={styles.row}>
            <Button label="Повторить" variant="primary" style={styles.flex} busy={busy === "retry"} onPress={() => void retry()} />
            <Button label="Отклонить" variant="danger" style={styles.flex} busy={busy === "discard"} onPress={() => void discard()} />
          </View>
        </>
      ) : null}

      {capture.status === "proposed" && drafts ? (
        <>
          {drafts.map((draft, index) => (
            <DraftEditor
              key={index}
              draft={draft}
              multiple={drafts.length > 1}
              projects={projects}
              onProjectAdded={onProjectAdded}
              onChange={(patch) => updateDraft(index, patch)}
            />
          ))}
          {error ? <ErrorText>{error}</ErrorText> : null}
          <View style={styles.row}>
            <Button label="Отклонить" variant="danger" style={styles.flex} busy={busy === "discard"} onPress={() => void discard()} />
            <Button label="Принять" variant="primary" style={styles.flex} busy={busy === "accept"} onPress={() => void accept(false)} />
          </View>
          <Button label="Принять и на доску" busy={busy === "promote"} onPress={() => void accept(true)} />
        </>
      ) : null}

      {capture.status === "proposed" && !drafts ? <ErrorText>Предложение LLM не распознано</ErrorText> : null}
      {capture.status !== "proposed" && error ? <ErrorText>{error}</ErrorText> : null}
    </Card>
  );
}

function DraftEditor({
  draft,
  multiple,
  projects,
  onProjectAdded,
  onChange,
}: {
  draft: ProposalDraft;
  multiple: boolean;
  projects: readonly ProjectRow[];
  onProjectAdded: (project: ProjectRow) => void;
  onChange: (patch: Partial<ProposalDraft>) => void;
}) {
  const [tagsText, setTagsText] = useState(draft.tags.join(", "));
  const counters = draftCounters(draft);
  const problems = validateDraft(draft);

  return (
    <View style={[styles.draft, !draft.include && { opacity: 0.5 }]}>
      {multiple ? (
        <Chip label={draft.include ? "✓ Включено" : "Пропустить"} selected={draft.include} onPress={() => onChange({ include: !draft.include })} />
      ) : null}
      <Field label="Заголовок" value={draft.title} onChangeText={(title) => onChange({ title })} />
      <Field
        label="Саммари"
        hint={`${counters.summaryChars}/${MAX_SUMMARY_CHARS}`}
        error={counters.summaryChars > MAX_SUMMARY_CHARS}
        value={draft.summary}
        onChangeText={(summary) => onChange({ summary })}
        multiline
        style={{ minHeight: 64 }}
      />
      <SectionTitle>Тип</SectionTitle>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {NoteTypeSchema.options.map((type) => (
          <Chip key={type} label={noteTypeLabel[type]} selected={draft.type === type} onPress={() => onChange({ type })} />
        ))}
      </ScrollView>
      <SectionTitle>Проект</SectionTitle>
      <ProjectPicker
        projects={projects}
        value={draft.project_key}
        onChange={(project_key) => onChange({ project_key })}
        onProjectAdded={onProjectAdded}
      />
      <Field
        label="Теги"
        value={tagsText}
        onChangeText={(value) => {
          setTagsText(value);
          onChange({ tags: parseTags(value) });
        }}
        autoCapitalize="none"
        placeholder="через запятую"
      />
      <Field
        label="Текст (Markdown)"
        hint={`${counters.bodyBytes}/${MAX_NOTE_BYTES} B`}
        error={counters.bodyBytes > MAX_NOTE_BYTES}
        value={draft.body_md}
        onChangeText={(body_md) => onChange({ body_md })}
        multiline
        style={{ minHeight: 140, fontFamily: "monospace", fontSize: 14 }}
      />
      {draft.links.length > 0 ? (
        <>
          <SectionTitle>Связи</SectionTitle>
          {draft.links.map((link, index) => (
            <Chip
              key={`${link.note_id}-${link.kind}`}
              label={`${link.enabled ? "✓" : "○"} ${link.kind}: ${link.reason || link.note_id.slice(0, 8)}`}
              selected={link.enabled}
              onPress={() =>
                onChange({ links: draft.links.map((l, i) => (i === index ? { ...l, enabled: !l.enabled } : l)) })
              }
            />
          ))}
        </>
      ) : null}
      {draft.include && problems.length > 0 ? <ErrorText>{problems.join(" · ")}</ErrorText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, gap: space.md },
  cardHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  row: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  chips: { gap: space.sm, paddingVertical: 2 },
  draft: { gap: space.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.md },
});
