import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, NoteTypeSchema, TriageResultSchema } from "@cortex/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { FlatList, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { OutboxBanner } from "../../src/components/OutboxBanner";
import { ProjectPicker } from "../../src/components/ProjectPicker";
import { Badge, Button, Card, Chip, Empty, ErrorText, Field, SectionTitle } from "../../src/components/ui";
import { captureStatusLabel, formatDateTime, noteTypeLabel } from "../../src/labels";
import {
  acceptProposal,
  draftCounters,
  draftFromProposal,
  parseTags,
  validateDraft,
  type ProposalDraft,
} from "../../src/lib/accept";
import { supabaseAcceptApi, type CaptureRow, type ProjectRow } from "../../src/lib/notes";
import { errorMessage } from "../../src/lib/outboxSync";
import { pruneDrafts } from "../../src/lib/workspace";
import { useClient } from "../../src/state/app";
import { useWorkspace } from "../../src/state/workspace";
import { colors, font, space } from "../../src/theme";

export default function InboxScreen() {
  const { captures, projects, inboxError, reloadCaptures, bumpNotesVersion } = useWorkspace();
  const [drafts, setDrafts] = useState<Record<string, ProposalDraft[]>>({});
  // Accepted/discarded locally; hidden until the reload confirms it left the open list.
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void reloadCaptures();
    }, [reloadCaptures]),
  );

  // Background reloads keep edits for captures that are still proposed.
  useEffect(() => {
    setDrafts((current) => pruneDrafts(current, captures));
    setHandled((current) => {
      const next = new Set([...current].filter((id) => captures.some((c) => c.id === id)));
      return next.size === current.size ? current : next;
    });
  }, [captures]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await reloadCaptures();
    setRefreshing(false);
  }, [reloadCaptures]);

  const draftsFor = (capture: CaptureRow): ProposalDraft[] | null => {
    if (drafts[capture.id]) return drafts[capture.id] ?? null;
    const parsed = TriageResultSchema.safeParse(capture.proposal);
    return parsed.success ? parsed.data.items.map(draftFromProposal) : null;
  };

  return (
    <FlatList
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={styles.list}
      data={captures.filter((c) => !handled.has(c.id))}
      keyExtractor={(item) => item.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
      ListHeaderComponent={
        <View style={styles.header}>
          <OutboxBanner />
          {inboxError ? <ErrorText>{inboxError}</ErrorText> : null}
        </View>
      }
      ListEmptyComponent={<Empty title="Inbox is empty" hint="New captures show up here once processed" />}
      keyboardShouldPersistTaps="handled"
      renderItem={({ item }) => (
        <CaptureCard
          capture={item}
          drafts={draftsFor(item)}
          projects={projects}
          onDraftsChange={(next) => setDrafts((current) => ({ ...current, [item.id]: next }))}
          onDone={(accepted) => {
            setHandled((current) => new Set(current).add(item.id));
            if (accepted) bumpNotesVersion();
            void reloadCaptures();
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
  onDraftsChange,
  onDone,
}: {
  capture: CaptureRow;
  drafts: ProposalDraft[] | null;
  projects: readonly ProjectRow[];
  onDraftsChange: (drafts: ProposalDraft[]) => void;
  onDone: (accepted: boolean) => void;
}) {
  const client = useClient();
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "promote" | "discard" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const status = captureStatusLabel[capture.status];
  const source = capture.transcript ?? capture.raw_text ?? (capture.kind === "audio" ? "🎙 Voice note" : "");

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
      onDone(true);
      const first = result.noteIds[0];
      if (promote && first) router.push({ pathname: "/note/[id]", params: { id: first, promote: "1" } });
    });

  const discard = () =>
    run("discard", async () => {
      const { error: updateError } = await client.from("captures").update({ status: "discarded" }).eq("id", capture.id);
      if (updateError) throw new Error(updateError.message);
      onDone(false);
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
        <Text style={font.small}>{formatDateTime(capture.created_at)}</Text>
      </View>
      {source ? (
        <Text style={[font.body, { color: colors.textMuted }]} numberOfLines={capture.status === "proposed" ? 3 : 6}>
          {source}
        </Text>
      ) : null}

      {capture.status === "failed" ? (
        <>
          <ErrorText>{capture.error ?? "Unknown error"}</ErrorText>
          <View style={styles.row}>
            <Button label="Retry" variant="primary" style={styles.flex} busy={busy === "retry"} onPress={() => void retry()} />
            <Button label="Discard" variant="danger" style={styles.flex} busy={busy === "discard"} onPress={() => void discard()} />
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
              onChange={(patch) => updateDraft(index, patch)}
            />
          ))}
          {error ? <ErrorText>{error}</ErrorText> : null}
          <View style={styles.row}>
            <Button label="Discard" variant="danger" style={styles.flex} busy={busy === "discard"} onPress={() => void discard()} />
            <Button label="Accept" variant="primary" style={styles.flex} busy={busy === "accept"} onPress={() => void accept(false)} />
          </View>
          <Button label="Accept and add to board" busy={busy === "promote"} onPress={() => void accept(true)} />
        </>
      ) : null}

      {capture.status === "proposed" && !drafts ? <ErrorText>Could not read the LLM proposal</ErrorText> : null}
      {capture.status !== "proposed" && error ? <ErrorText>{error}</ErrorText> : null}
    </Card>
  );
}

function DraftEditor({
  draft,
  multiple,
  projects,
  onChange,
}: {
  draft: ProposalDraft;
  multiple: boolean;
  projects: readonly ProjectRow[];
  onChange: (patch: Partial<ProposalDraft>) => void;
}) {
  const [tagsText, setTagsText] = useState(draft.tags.join(", "));
  const counters = draftCounters(draft);
  const problems = validateDraft(draft);

  return (
    <View style={[styles.draft, !draft.include && { opacity: 0.5 }]}>
      {multiple ? (
        <Chip label={draft.include ? "✓ Included" : "Skip"} selected={draft.include} onPress={() => onChange({ include: !draft.include })} />
      ) : null}
      <Field label="Title" value={draft.title} onChangeText={(title) => onChange({ title })} />
      <Field
        label="Summary"
        hint={`${counters.summaryChars}/${MAX_SUMMARY_CHARS}`}
        error={counters.summaryChars > MAX_SUMMARY_CHARS}
        value={draft.summary}
        onChangeText={(summary) => onChange({ summary })}
        multiline
        style={{ minHeight: 64 }}
      />
      <SectionTitle>Type</SectionTitle>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {NoteTypeSchema.options.map((type) => (
          <Chip key={type} label={noteTypeLabel[type]} selected={draft.type === type} onPress={() => onChange({ type })} />
        ))}
      </ScrollView>
      <SectionTitle>Project</SectionTitle>
      <ProjectPicker
        projects={projects}
        value={draft.project_key}
        onChange={(project_key) => onChange({ project_key })}
      />
      <Field
        label="Tags"
        value={tagsText}
        onChangeText={(value) => {
          setTagsText(value);
          onChange({ tags: parseTags(value) });
        }}
        autoCapitalize="none"
        placeholder="comma-separated"
      />
      <Field
        label="Body (Markdown)"
        hint={`${counters.bodyBytes}/${MAX_NOTE_BYTES} B`}
        error={counters.bodyBytes > MAX_NOTE_BYTES}
        value={draft.body_md}
        onChangeText={(body_md) => onChange({ body_md })}
        multiline
        style={{ minHeight: 140, fontFamily: "monospace", fontSize: 14 }}
      />
      {draft.links.length > 0 ? (
        <>
          <SectionTitle>Links</SectionTitle>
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
  header: { gap: space.md },
  cardHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  row: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  chips: { gap: space.sm, paddingVertical: 2 },
  draft: { gap: space.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.md },
});
