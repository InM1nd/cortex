import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, NoteTypeSchema, TriageResultSchema, type CaptureSource } from "@cortex/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Markdown } from "../../src/components/Markdown";
import { OutboxBanner } from "../../src/components/OutboxBanner";
import { ProjectPicker } from "../../src/components/ProjectPicker";
import {
  Button,
  Chip,
  Dot,
  Empty,
  ErrorText,
  Field,
  Icon,
  PropertyRow,
  PropertyTable,
  SectionTitle,
  TagList,
  type IconName,
} from "../../src/components/ui";
import { noteTypeLabel, plural, projectColor, projectLabel, relativeTime, sourceLabel } from "../../src/labels";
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
import { colors, font, monoFamily, radius, space } from "../../src/theme";

const PROCESSING = new Set(["queued", "transcribing", "triaging"]);

const SOURCE_ICON: Record<CaptureSource, IconName> = {
  android: "smartphone",
  mac: "monitor",
  mcp: "cpu",
  share: "share-2",
  tandem: "layers",
};

export default function InboxScreen() {
  const { captures, projects, inboxError, reloadCaptures, bumpNotesVersion } = useWorkspace();
  const [drafts, setDrafts] = useState<Record<string, ProposalDraft[]>>({});
  // Accepted/discarded locally; hidden until the reload confirms it left the open list.
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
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

  const visible = captures.filter((c) => !handled.has(c.id));
  const processing = visible.filter((c) => PROCESSING.has(c.status));
  // Failed first (they need a decision), then ready-for-review, newest first within each.
  const list = [...visible.filter((c) => c.status === "failed"), ...visible.filter((c) => c.status === "proposed")];
  const ready = list.filter((c) => c.status === "proposed").length;

  const toggleEditing = (id: string) =>
    setEditing((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <FlatList
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={styles.list}
      data={list}
      keyExtractor={(item) => item.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
      ListHeaderComponent={
        <View style={styles.header}>
          <OutboxBanner />
          {inboxError ? <ErrorText>{inboxError}</ErrorText> : null}
          {processing.length > 0 ? (
            <View style={styles.processing} accessibilityLiveRegion="polite">
              <Dot color={colors.warning} />
              <Text style={styles.processingText}>Sorting {plural(processing.length, "capture")}…</Text>
              <Text style={styles.processingMeta}>{processing.map((c) => c.status).join(" · ")}</Text>
            </View>
          ) : null}
          {list.length > 0 ? (
            <SectionTitle aside={<Text style={font.monoSm}>{list.length}</Text>}>
              {ready > 0 ? `${ready} ready for review` : "Needs attention"}
            </SectionTitle>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        processing.length === 0 ? <Empty icon="inbox" title="Inbox zero" hint="New captures show up here once they're sorted" /> : undefined
      }
      keyboardShouldPersistTaps="handled"
      renderItem={({ item }) => (
        <CaptureCard
          capture={item}
          drafts={draftsFor(item)}
          projects={projects}
          editing={editing.has(item.id)}
          onToggleEditing={() => toggleEditing(item.id)}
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
  editing,
  onToggleEditing,
  onDraftsChange,
  onDone,
}: {
  capture: CaptureRow;
  drafts: ProposalDraft[] | null;
  projects: readonly ProjectRow[];
  editing: boolean;
  onToggleEditing: () => void;
  onDraftsChange: (drafts: ProposalDraft[]) => void;
  onDone: (accepted: boolean) => void;
}) {
  const client = useClient();
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "promote" | "discard" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = capture.transcript ?? capture.raw_text ?? "";
  const origin = `${sourceLabel[capture.source]}${capture.kind === "audio" ? " · voice" : ""}`;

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

  if (capture.status === "failed") {
    return (
      <View style={styles.failed}>
        <View style={styles.failedHeader}>
          <Icon name="alert-triangle" size={15} color={colors.danger} />
          <Text style={styles.failedTitle}>Capture failed</Text>
          <Text style={styles.time}>
            {origin} · {relativeTime(capture.created_at)}
          </Text>
        </View>
        <Text style={styles.failedDetail}>{capture.error ?? "Unknown error"}</Text>
        {source ? (
          <Text style={styles.failedSource} numberOfLines={2}>
            {source}
          </Text>
        ) : null}
        {error ? <ErrorText>{error}</ErrorText> : null}
        <View style={styles.row}>
          <Button label="Dismiss" variant="danger" size="sm" busy={busy === "discard"} onPress={() => void discard()} />
          <Button label="Retry" icon="refresh-cw" size="sm" busy={busy === "retry"} onPress={() => void retry()} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <View style={styles.origin}>
        <Icon name={capture.kind === "audio" ? "mic" : SOURCE_ICON[capture.source]} size={13} color={colors.textMuted} />
        <Text style={styles.originText}>{origin}</Text>
        <Text style={styles.time}>{relativeTime(capture.created_at)}</Text>
      </View>
      {source ? (
        <View style={styles.quote}>
          <Text style={styles.quoteText} numberOfLines={3}>
            {source}
          </Text>
        </View>
      ) : null}

      {drafts ? (
        drafts.map((draft, index) => {
          const multiple = drafts.length > 1;
          const body = editing ? (
            <DraftEditor draft={draft} projects={projects} onChange={(patch) => updateDraft(index, patch)} />
          ) : (
            <ItemPreview draft={draft} />
          );
          if (!multiple) return <View key={index}>{body}</View>;
          return (
            <View key={index} style={[styles.boxed, !draft.include && { opacity: 0.5 }]}>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: draft.include }}
                onPress={() => updateDraft(index, { include: !draft.include })}
                style={styles.boxedHeader}
              >
                <Text style={styles.boxedLabel}>
                  ITEM {index + 1}/{drafts.length}
                </Text>
                <Icon name={draft.include ? "check-square" : "square"} size={14} color={draft.include ? colors.text : colors.textFaint} />
                <Text style={[styles.boxedLabel, draft.include && { color: colors.textSoft }]}>{draft.include ? "include" : "skip"}</Text>
              </Pressable>
              {body}
            </View>
          );
        })
      ) : (
        <ErrorText>Could not read the LLM proposal</ErrorText>
      )}

      {editing ? <Button label="Done editing" variant="ghost" size="sm" icon="check" onPress={onToggleEditing} /> : null}
      {error ? <ErrorText>{error}</ErrorText> : null}

      <View style={styles.actions}>
        <Button label="Dismiss" variant="danger" busy={busy === "discard"} onPress={() => void discard()} />
        <Button label={editing ? "Done" : "Edit"} disabled={!drafts} onPress={onToggleEditing} />
        <Button
          label="Board"
          disabled={!drafts}
          busy={busy === "promote"}
          accessibilityLabel="Keep and add to board"
          onPress={() => void accept(true)}
        />
        <Button label="Keep" variant="primary" style={styles.flex} disabled={!drafts} busy={busy === "accept"} onPress={() => void accept(false)} />
      </View>
    </View>
  );
}

function ItemPreview({ draft }: { draft: ProposalDraft }) {
  const links = draft.links.filter((link) => link.enabled).length;
  const problems = draft.include ? validateDraft(draft) : [];
  return (
    <View style={{ gap: 10 }}>
      <PropertyTable>
        <PropertyRow label="type">{noteTypeLabel[draft.type]}</PropertyRow>
        <PropertyRow label="project">
          <Dot color={projectColor(draft.project_key)} />
          <Text style={styles.value}>{projectLabel(draft.project_key)}</Text>
        </PropertyRow>
        <PropertyRow label="tags">
          <TagList tags={draft.tags} />
        </PropertyRow>
        <PropertyRow label="links">
          <Text style={[styles.value, { fontFamily: monoFamily, fontSize: 12 }]}>{links > 0 ? plural(links, "link") : "—"}</Text>
        </PropertyRow>
      </PropertyTable>
      <Text style={styles.itemTitle}>{draft.title}</Text>
      {draft.summary ? <Text style={styles.itemSummary}>{draft.summary}</Text> : null}
      {draft.body_md.trim() ? (
        <View style={styles.bodyPreview}>
          <Markdown source={draft.body_md} />
        </View>
      ) : null}
      {problems.length > 0 ? <ErrorText>{problems.join(" · ")}</ErrorText> : null}
    </View>
  );
}

function DraftEditor({
  draft,
  projects,
  onChange,
}: {
  draft: ProposalDraft;
  projects: readonly ProjectRow[];
  onChange: (patch: Partial<ProposalDraft>) => void;
}) {
  const [tagsText, setTagsText] = useState(draft.tags.join(", "));
  const counters = draftCounters(draft);
  const problems = validateDraft(draft);

  return (
    <View style={styles.draft}>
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
      <Text style={styles.fieldLabel}>Type</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        {NoteTypeSchema.options.map((type) => (
          <Chip key={type} label={noteTypeLabel[type]} selected={draft.type === type} onPress={() => onChange({ type })} />
        ))}
      </ScrollView>
      <Text style={styles.fieldLabel}>Project</Text>
      <ProjectPicker projects={projects} value={draft.project_key} onChange={(project_key) => onChange({ project_key })} />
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
        label="Body"
        hint={`${counters.bodyBytes}/${MAX_NOTE_BYTES} B`}
        error={counters.bodyBytes > MAX_NOTE_BYTES}
        value={draft.body_md}
        onChangeText={(body_md) => onChange({ body_md })}
        multiline
        mono
        style={{ minHeight: 140 }}
      />
      {draft.links.length > 0 ? (
        <>
          <Text style={styles.fieldLabel}>Links</Text>
          <View style={styles.wrap}>
            {draft.links.map((link, index) => (
              <Chip
                key={`${link.note_id}-${link.kind}`}
                icon={link.enabled ? "check" : "link-2"}
                label={`${link.kind}: ${link.reason || link.note_id.slice(0, 8)}`}
                selected={link.enabled}
                onPress={() => onChange({ links: draft.links.map((l, i) => (i === index ? { ...l, enabled: !l.enabled } : l)) })}
              />
            ))}
          </View>
        </>
      ) : null}
      {draft.include && problems.length > 0 ? <ErrorText>{problems.join(" · ")}</ErrorText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  header: { gap: 10 },
  processing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 34,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
  },
  processingText: { fontFamily: monoFamily, fontSize: 12, color: colors.textSoft },
  processingMeta: { flex: 1, textAlign: "right", ...font.monoSm },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: space.md,
  },
  origin: { flexDirection: "row", alignItems: "center", gap: 7 },
  originText: { flex: 1, fontSize: 12.5, color: colors.textMuted },
  time: { ...font.monoSm },
  quote: {
    backgroundColor: colors.quoteBg,
    borderLeftWidth: 2,
    borderLeftColor: colors.input,
    borderRadius: 4,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
  },
  quoteText: { fontSize: 13.5, lineHeight: 19, color: colors.textMuted },
  value: { fontSize: 13, lineHeight: 19, color: colors.textSoft },
  itemTitle: { fontSize: 18, fontWeight: "600", lineHeight: 23, color: colors.text, letterSpacing: -0.2 },
  itemSummary: { ...font.bodySoft },
  bodyPreview: { maxHeight: 132, overflow: "hidden" },
  boxed: {
    backgroundColor: colors.boxedBg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: space.md,
    gap: 10,
  },
  boxedHeader: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 24 },
  boxedLabel: { ...font.monoSm, letterSpacing: 0.6 },
  actions: {
    flexDirection: "row",
    gap: 6,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  row: { flexDirection: "row", gap: space.sm, justifyContent: "flex-end" },
  flex: { flex: 1 },
  chips: { gap: 6, paddingVertical: 2 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  draft: { gap: 10 },
  fieldLabel: { fontSize: 12.5, fontWeight: "500", color: colors.textSoft },
  failed: {
    backgroundColor: colors.dangerSurface,
    borderRadius: radius.md,
    padding: 14,
    gap: space.sm,
  },
  failedHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  failedTitle: { flex: 1, fontSize: 14, fontWeight: "700", color: colors.danger },
  failedDetail: { fontSize: 13, lineHeight: 18, color: colors.textSoft },
  failedSource: { fontSize: 12.5, lineHeight: 17, color: colors.textMuted },
});
