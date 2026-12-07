import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, NoteTypeSchema, TriageResultSchema, type CaptureSource } from "@cortex/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { Markdown } from "../../src/components/Markdown";
import { OutboxBanner } from "../../src/components/OutboxBanner";
import { ProjectGlyph } from "../../src/components/ProjectGlyph";
import { ProjectPicker } from "../../src/components/ProjectPicker";
import {
  Button,
  Chip,
  Dot,
  Empty,
  ErrorText,
  Field,
  Icon,
  IconButton,
  PropertyRow,
  PropertyTable,
  Segmented,
  TagList,
  type IconName,
} from "../../src/components/ui";
import { noteTypeLabel, plural, projectLabel, relativeTime, sourceLabel } from "../../src/labels";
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
import { makeStyles, useTheme } from "../../src/state/uiStyle";
import { useWorkspace } from "../../src/state/workspace";
import { monoFamily, radius, space } from "../../src/theme";

const PROCESSING = new Set(["queued", "transcribing", "triaging"]);

const SOURCE_ICON: Record<CaptureSource, IconName> = {
  android: "smartphone",
  mac: "monitor",
  mcp: "cpu",
  share: "share-2",
  tandem: "layers",
};

/** One-line name for a capture: its first proposed title, else the start of what was captured. */
function captureTitle(capture: CaptureRow, drafts: ProposalDraft[] | null): string {
  if (capture.status === "failed") return "Capture failed";
  const first = drafts?.[0]?.title.trim();
  if (first) return first;
  const source = (capture.transcript ?? capture.raw_text ?? "").trim().split("\n")[0] ?? "";
  return source || "Capture";
}

export default function InboxScreen() {
  const { captures, projects, inboxError, reloadCaptures, bumpNotesVersion } = useWorkspace();
  const { colors, reviewLayout, setUiStyle } = useTheme();
  const styles = useStyles();
  const [drafts, setDrafts] = useState<Record<string, ProposalDraft[]>>({});
  // Accepted/discarded locally; hidden until the reload confirms it left the open list.
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);
  /** Cards mode: position in the queue. List mode: the capture opened from the list. */
  const [index, setIndex] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);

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
  const queue = [...visible.filter((c) => c.status === "failed"), ...visible.filter((c) => c.status === "proposed")];
  const position = Math.min(index, Math.max(0, queue.length - 1));
  const opened = reviewLayout === "list" && openId ? queue.find((c) => c.id === openId) : undefined;

  const toggleEditing = (id: string) =>
    setEditing((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const card = (item: CaptureRow) => (
    <CaptureCard
      key={item.id}
      capture={item}
      drafts={draftsFor(item)}
      projects={projects}
      editing={editing.has(item.id)}
      onToggleEditing={() => toggleEditing(item.id)}
      onDraftsChange={(next) => setDrafts((current) => ({ ...current, [item.id]: next }))}
      onDone={(accepted) => {
        setHandled((current) => new Set(current).add(item.id));
        if (accepted) bumpNotesVersion();
        // List mode: back to the queue once the opened capture is handled.
        if (openId === item.id) setOpenId(null);
        void reloadCaptures();
      }}
    />
  );

  let body: ReactNode;
  if (queue.length === 0) {
    body = processing.length === 0 ? <Empty icon="inbox" title="Inbox zero" hint="New captures show up here once they're sorted" /> : null;
  } else if (reviewLayout === "cards") {
    const current = queue[position]!;
    const next = queue[position + 1];
    const remaining = queue.length - position;
    body = (
      <View>
        <View style={[styles.stack, { paddingBottom: remaining > 2 ? 12 : remaining > 1 ? 6 : 0 }]}>
          {remaining > 2 ? <View style={[styles.ghost, styles.ghostBack]} /> : null}
          {remaining > 1 ? <View style={[styles.ghost, styles.ghostMid]} /> : null}
          <View style={styles.front}>{card(current)}</View>
        </View>
        <View style={styles.pager}>
          <IconButton
            icon="chevron-left"
            size={40}
            color={position > 0 ? colors.text : colors.textFaint}
            accessibilityLabel="Previous capture"
            onPress={() => setIndex(Math.max(0, position - 1))}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!next}
            onPress={() => setIndex(position + 1)}
            style={({ pressed }) => [styles.nextPreview, pressed && { backgroundColor: colors.rowHover }]}
          >
            {next ? (
              <>
                <Text style={styles.nextLabel}>NEXT</Text>
                <Text style={styles.nextTitle} numberOfLines={1}>
                  {captureTitle(next, draftsFor(next))}
                </Text>
              </>
            ) : (
              <Text style={styles.nextLabel}>LAST IN QUEUE</Text>
            )}
          </Pressable>
          <IconButton
            icon="chevron-right"
            size={40}
            color={next ? colors.text : colors.textFaint}
            accessibilityLabel="Next capture"
            onPress={() => setIndex(Math.min(queue.length - 1, position + 1))}
          />
        </View>
      </View>
    );
  } else if (opened) {
    const at = queue.indexOf(opened);
    body = (
      <View style={{ gap: space.md }}>
        <Pressable accessibilityRole="button" onPress={() => setOpenId(null)} style={styles.backBar}>
          <Icon name="arrow-left" size={15} color={colors.textSoft} />
          <Text style={styles.backText}>All captures</Text>
          <Text style={styles.counter}>
            {at + 1} / {queue.length}
          </Text>
        </Pressable>
        {card(opened)}
      </View>
    );
  } else {
    body = <ReviewList queue={queue} draftsFor={draftsFor} onOpen={setOpenId} />;
  }

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Segmented
          compact
          options={[
            { value: "cards", label: "Cards", icon: "layers" },
            { value: "list", label: "List", icon: "list" },
          ]}
          value={reviewLayout}
          onChange={(value) => setUiStyle({ reviewLayout: value })}
        />
        <Text style={styles.counter} accessibilityLabel="Review progress">
          {queue.length === 0 ? "0" : reviewLayout === "cards" ? `${position + 1} / ${queue.length}` : plural(queue.length, "item")}
        </Text>
      </View>
      <ScrollView
        style={styles.root}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
      >
        <OutboxBanner />
        {inboxError ? <ErrorText>{inboxError}</ErrorText> : null}
        {body}
      </ScrollView>
      {processing.length > 0 ? (
        <View style={styles.processing} accessibilityLiveRegion="polite">
          <Dot color={colors.warning} />
          <Text style={styles.processingText}>Sorting {plural(processing.length, "capture")}…</Text>
          <Text style={styles.processingMeta} numberOfLines={1}>
            {processing.map((c) => c.status).join(" · ")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** Compact queue: Attention (failed) first, then one group per project. */
function ReviewList({
  queue,
  draftsFor,
  onOpen,
}: {
  queue: readonly CaptureRow[];
  draftsFor: (capture: CaptureRow) => ProposalDraft[] | null;
  onOpen: (id: string) => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const groups = new Map<string, { title: string; projectKey: string | null | undefined; items: CaptureRow[] }>();
  for (const capture of queue) {
    const drafts = draftsFor(capture);
    const projectKey = capture.status === "failed" ? undefined : (drafts?.[0]?.project_key ?? null);
    const key = projectKey === undefined ? "__attention__" : (projectKey ?? "__none__");
    const group = groups.get(key) ?? { title: projectKey === undefined ? "Attention" : projectLabel(projectKey), projectKey, items: [] };
    group.items.push(capture);
    groups.set(key, group);
  }
  return (
    <View style={{ gap: space.md }}>
      {[...groups.entries()].map(([key, group]) => (
        <View key={key} style={styles.group}>
          <View style={styles.groupHeader}>
            {group.projectKey === undefined ? (
              <Icon name="alert-triangle" size={12} color={colors.danger} />
            ) : (
              <ProjectGlyph projectKey={group.projectKey} size={13} />
            )}
            <Text style={[styles.groupTitle, group.projectKey === undefined && { color: colors.danger }]}>{group.title.toUpperCase()}</Text>
            <Text style={styles.groupCount}>{group.items.length}</Text>
          </View>
          <View style={styles.groupCard}>
            {group.items.map((capture, n) => {
              const drafts = draftsFor(capture);
              const failed = capture.status === "failed";
              const meta = failed
                ? (capture.error ?? "Unknown error")
                : [drafts?.[0] ? noteTypeLabel[drafts[0].type] : null, drafts && drafts.length > 1 ? plural(drafts.length, "item") : null, sourceLabel[capture.source]]
                    .filter(Boolean)
                    .join(" · ");
              return (
                <Pressable
                  key={capture.id}
                  accessibilityRole="button"
                  accessibilityLabel={captureTitle(capture, drafts)}
                  onPress={() => onOpen(capture.id)}
                  style={({ pressed }) => [styles.listRow, n > 0 && styles.listDivider, pressed && { backgroundColor: colors.rowHover }]}
                >
                  <Icon
                    name={failed ? "alert-triangle" : capture.kind === "audio" ? "mic" : SOURCE_ICON[capture.source]}
                    size={14}
                    color={failed ? colors.danger : colors.textMuted}
                  />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.listTitle} numberOfLines={1}>
                      {captureTitle(capture, drafts)}
                    </Text>
                    <Text style={[styles.listMeta, failed && { color: colors.danger }]} numberOfLines={1}>
                      {meta}
                    </Text>
                  </View>
                  <Text style={styles.time}>{relativeTime(capture.created_at)}</Text>
                  <Icon name="chevron-right" size={14} color={colors.textFaint} />
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
    </View>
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
  const { colors } = useTheme();
  const styles = useStyles();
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
  const styles = useStyles();
  const links = draft.links.filter((link) => link.enabled).length;
  const problems = draft.include ? validateDraft(draft) : [];
  return (
    <View style={{ gap: 10 }}>
      <PropertyTable>
        <PropertyRow label="type">{noteTypeLabel[draft.type]}</PropertyRow>
        <PropertyRow label="project">
          <ProjectGlyph projectKey={draft.project_key} size={13} />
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
  const styles = useStyles();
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

const useStyles = makeStyles((colors, font) => ({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.bg,
  },
  counter: { ...font.mono, color: colors.textMuted },
  stack: { position: "relative" },
  front: { zIndex: 2 },
  ghost: {
    position: "absolute",
    bottom: 0,
    height: 40,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  ghostMid: { left: 8, right: 8, bottom: 6, zIndex: 1 },
  ghostBack: { left: 16, right: 16, zIndex: 0, opacity: 0.7 },
  pager: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: space.md },
  nextPreview: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 40,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  nextLabel: { ...font.monoSm, letterSpacing: 1 },
  nextTitle: { flex: 1, fontSize: 13, color: colors.textSoft },
  backBar: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 },
  backText: { flex: 1, fontSize: 13.5, fontWeight: "500", color: colors.textSoft },
  group: { gap: 6 },
  groupHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2 },
  groupTitle: { fontFamily: monoFamily, fontSize: 10.5, letterSpacing: 1, color: colors.textMuted },
  groupCount: { ...font.monoSm },
  groupCard: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, overflow: "hidden" },
  listRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 54, paddingHorizontal: space.md, paddingVertical: 8 },
  listDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  listTitle: { fontSize: 14, fontWeight: "500", color: colors.text },
  listMeta: { fontFamily: monoFamily, fontSize: 11, color: colors.textFaint },
  processing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 36,
    paddingHorizontal: space.lg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.warningSurface,
  },
  processingText: { fontFamily: monoFamily, fontSize: 12, color: colors.warning },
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
}));
