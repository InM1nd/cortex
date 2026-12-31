import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, NoteTypeSchema, TriageResultSchema, type CaptureSource } from "@cortex/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { CaptureFab, FAB_CLEARANCE } from "../../src/components/CaptureFab";
import { Markdown } from "../../src/components/Markdown";
import { OutboxBanner } from "../../src/components/OutboxBanner";
import { ReviewQueueBanner } from "../../src/components/ReviewQueueBanner";
import { ProjectGlyph } from "../../src/components/ProjectGlyph";
import { AddProjectModal, ProjectPicker } from "../../src/components/ProjectPicker";
import {
  Badge,
  Button,
  Chip,
  Dot,
  Empty,
  ErrorText,
  Field,
  Icon,
  PropertyRow,
  PropertyTable,
  Segmented,
  TagList,
  type IconName,
} from "../../src/components/ui";
import { noteTypeLabel, plural, relativeTime, sourceLabel } from "../../src/labels";
import {
  acceptProposal,
  assignNewProject,
  draftCounters,
  draftFromProposal,
  draftsProblem,
  parseTags,
  resolveNewProject,
  suggestedProjects,
  validateDraft,
  type ProposalDraft,
} from "../../src/lib/accept";
import { supabaseAcceptApi, type CaptureRow, type ProjectRow } from "../../src/lib/notes";
import { errorMessage } from "../../src/lib/outboxSync";
import { pruneDrafts } from "../../src/lib/workspace";
import { useClient } from "../../src/state/app";
import { makeStyles, useTheme } from "../../src/state/uiStyle";
import { useWorkspace } from "../../src/state/workspace";
import { cardRadius, monoFamily, radius, space } from "../../src/theme";
import { HorizontalScroll } from "../../src/components/HorizontalScroll";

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

/** The capture's edited drafts, else its proposal; suggested projects that exist by now are filled in. */
function currentDrafts(edited: Record<string, ProposalDraft[]>, capture: CaptureRow, projects: readonly ProjectRow[]): ProposalDraft[] | null {
  const resolve = (draft: ProposalDraft) => resolveNewProject(draft, projects);
  const own = edited[capture.id];
  if (own) return own.map(resolve);
  const parsed = TriageResultSchema.safeParse(capture.proposal);
  return parsed.success ? parsed.data.items.map(draftFromProposal).map(resolve) : null;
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
  /** List mode: the capture opened from the list. */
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

  const draftsFor = (capture: CaptureRow) => currentDrafts(drafts, capture, projects);

  const visible = captures.filter((c) => !handled.has(c.id));
  const processing = visible.filter((c) => PROCESSING.has(c.status));
  // Failed first (they need a decision), then ready-for-review, newest first within each.
  const queue = [...visible.filter((c) => c.status === "failed"), ...visible.filter((c) => c.status === "proposed")];
  const opened = reviewLayout === "list" && openId ? queue.find((c) => c.id === openId) : undefined;

  const toggleEditing = (id: string) =>
    setEditing((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const card = (item: CaptureRow, defaultExpanded = false) => (
    <CaptureCard
      key={item.id}
      defaultExpanded={defaultExpanded}
      capture={item}
      drafts={draftsFor(item)}
      projects={projects}
      editing={editing.has(item.id)}
      onToggleEditing={() => toggleEditing(item.id)}
      onDraftsChange={(next) => setDrafts((current) => ({ ...current, [item.id]: next }))}
      onProjectCreated={(suggestedKey, projectKey) =>
        setDrafts((current) => {
          const list = currentDrafts(current, item, projects);
          return list ? { ...current, [item.id]: assignNewProject(list, suggestedKey, projectKey) } : current;
        })
      }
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
    body = processing.length === 0 ? <Empty icon="inbox" title="Nothing to review" hint="New captures show up here once they're sorted" /> : null;
  } else if (reviewLayout === "cards") {
    // Every pending capture stays visible: scan the stream, expand one for details, act in one tap.
    body = <View style={{ gap: 10 }}>{queue.map((item) => card(item))}</View>;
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
        {card(opened, true)}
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
          {queue.length === 0 ? "0" : plural(queue.length, "item")}
        </Text>
      </View>
      <ScrollView
        style={styles.root}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
      >
        <OutboxBanner />
        <ReviewQueueBanner />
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
      <CaptureFab bottom={processing.length > 0 ? 52 : 16} />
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
  const { projectName } = useWorkspace();
  const groups = new Map<string, { title: string; projectKey: string | null | undefined; items: CaptureRow[] }>();
  for (const capture of queue) {
    const drafts = draftsFor(capture);
    const projectKey = capture.status === "failed" ? undefined : (drafts?.[0]?.project_key ?? null);
    const key = projectKey === undefined ? "__attention__" : (projectKey ?? "__none__");
    const group = groups.get(key) ?? { title: projectKey === undefined ? "Attention" : projectName(projectKey), projectKey, items: [] };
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
  defaultExpanded,
  drafts,
  projects,
  editing,
  onToggleEditing,
  onDraftsChange,
  onProjectCreated,
  onDone,
}: {
  capture: CaptureRow;
  defaultExpanded: boolean;
  drafts: ProposalDraft[] | null;
  projects: readonly ProjectRow[];
  editing: boolean;
  onToggleEditing: () => void;
  onDraftsChange: (drafts: ProposalDraft[]) => void;
  onProjectCreated: (suggestedKey: string, projectKey: string) => void;
  onDone: (accepted: boolean) => void;
}) {
  const client = useClient();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useStyles();
  const { projectName, queueReview, addProject } = useWorkspace();
  const [busy, setBusy] = useState<"accept" | "promote" | "discard" | "retry" | "project" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);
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

  // Saved on the phone first and sent when the server answers, so a PC that is off can't lose them.
  const decide = (decision: Parameters<typeof queueReview>[0]["decision"]) =>
    queueReview({ captureId: capture.id, title: captureTitle(capture, drafts), decision });

  const accept = (promote: boolean) =>
    run(promote ? "promote" : "accept", async () => {
      if (!drafts) return;
      const problem = draftsProblem(drafts);
      if (problem) throw new Error(problem);
      if (!promote) {
        await decide({ kind: "accept", drafts });
        onDone(true);
        return;
      }
      // Promoting opens the new note, so it needs the server now.
      const result = await acceptProposal(supabaseAcceptApi(client), capture.id, drafts);
      onDone(true);
      const first = result.noteIds[0];
      if (promote && first) router.push({ pathname: "/note/[id]", params: { id: first, promote: "1" } });
    });

  const discard = () =>
    run("discard", async () => {
      await decide({ kind: "discard" });
      onDone(false);
    });

  const retry = () =>
    run("retry", async () => {
      await decide({ kind: "requeue" });
      onDone(false);
    });

  /** Creates a suggested project and moves the waiting notes into it; Keep stays blocked meanwhile. */
  const createProject = async (suggestedKey: string, key: string, title: string) => {
    setBusy("project");
    setError(null);
    try {
      const created = await addProject(key, title);
      onProjectCreated(suggestedKey, created.key);
      return created;
    } finally {
      setBusy(null);
    }
  };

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

  const lead = drafts?.[0];
  const multiple = drafts !== null && drafts.length > 1;
  const summary = lead ? lead.summary.trim() : source.trim();
  const tags = lead?.tags ?? [];
  const open = expanded || editing;

  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityHint={open ? "Collapse details" : "Show details"}
        onPress={() => setExpanded(!expanded)}
        style={({ pressed }) => [styles.cardBody, pressed && { backgroundColor: colors.rowHover }]}
      >
        <View style={styles.meta}>
          {lead ? (
            <>
              <ProjectGlyph projectKey={lead.project_key} size={13} />
              <Text style={styles.metaProject} numberOfLines={1}>
                {projectName(lead.project_key)}
              </Text>
              <Badge label={noteTypeLabel[lead.type]} />
            </>
          ) : (
            <Text style={styles.metaProject}>Unsorted</Text>
          )}
          <View style={styles.flex} />
          {multiple ? <Text style={styles.splitPill}>{plural(drafts.length, "note")}</Text> : null}
          <Icon name={capture.kind === "audio" ? "mic" : SOURCE_ICON[capture.source]} size={12} color={colors.textFaint} />
          <Text style={styles.time} accessibilityLabel={origin}>
            {relativeTime(capture.created_at)}
          </Text>
        </View>
        <View style={styles.headline}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={styles.cardTitle} numberOfLines={2}>
              {captureTitle(capture, drafts)}
            </Text>
            {summary ? (
              <Text style={styles.cardSummary} numberOfLines={open ? undefined : 2}>
                {summary}
              </Text>
            ) : null}
            {tags.length > 0 ? (
              <Text style={styles.cardTags} numberOfLines={1}>
                {tags.map((tag) => `#${tag}`).join(" ")}
              </Text>
            ) : null}
          </View>
          <Icon name={open ? "chevron-up" : "chevron-down"} size={16} color={colors.textFaint} />
        </View>
      </Pressable>

      {suggestedProjects(drafts ?? []).map((project) => (
        <NewProjectBanner
          key={project.key}
          project={project}
          busy={busy === "project"}
          disabled={busy !== null}
          onCreate={(key, title) => createProject(project.key, key, title)}
          onError={(e) => setError(errorMessage(e))}
        />
      ))}

      {open ? (
        <View style={styles.details}>
          {source ? (
            <View style={styles.quote}>
              <Text style={styles.quoteText}>{source}</Text>
            </View>
          ) : null}
          {drafts ? (
            drafts.map((draft, index) => {
              const content = editing ? (
                <DraftEditor draft={draft} projects={projects} onChange={(patch) => updateDraft(index, patch)} />
              ) : (
                <ItemPreview draft={draft} heading={multiple} />
              );
              if (!multiple) return <View key={index}>{content}</View>;
              return (
                <View key={index} style={[styles.boxed, !draft.include && { opacity: 0.5 }]}>
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: draft.include }}
                    onPress={() => updateDraft(index, { include: !draft.include })}
                    style={styles.boxedHeader}
                  >
                    <Text style={styles.boxedLabel}>
                      NOTE {index + 1}/{drafts.length}
                    </Text>
                    <Icon name={draft.include ? "check-square" : "square"} size={14} color={draft.include ? colors.text : colors.textFaint} />
                    <Text style={[styles.boxedLabel, draft.include && { color: colors.textSoft }]}>{draft.include ? "include" : "skip"}</Text>
                  </Pressable>
                  {content}
                </View>
              );
            })
          ) : (
            <ErrorText>Could not read the LLM proposal</ErrorText>
          )}
          {editing ? <Button label="Done editing" variant="ghost" size="sm" icon="check" onPress={onToggleEditing} /> : null}
        </View>
      ) : null}

      {error ? (
        <View style={styles.cardError}>
          <ErrorText>{error}</ErrorText>
        </View>
      ) : null}

      <View style={styles.actions}>
        <ActionIcon icon="x" label="Dismiss" tone="danger" busy={busy === "discard"} onPress={() => void discard()} />
        <ActionIcon
          icon={editing ? "check" : "edit-2"}
          label={editing ? "Done editing" : "Edit"}
          active={editing}
          disabled={!drafts}
          onPress={() => {
            if (!editing) setExpanded(true);
            onToggleEditing();
          }}
        />
        <ActionIcon icon="columns" label="Keep and add to board" disabled={!drafts || busy === "project"} busy={busy === "promote"} onPress={() => void accept(true)} />
        <View style={styles.flex} />
        <Button
          label="Keep"
          icon="check"
          variant="primary"
          size="sm"
          style={styles.keep}
          disabled={!drafts || busy === "project"}
          busy={busy === "accept"}
          onPress={() => void accept(false)}
        />
      </View>
    </View>
  );
}

/** Triage thinks these notes belong to a project that doesn't exist yet; without a tap they stay in "No project". */
function NewProjectBanner({
  project,
  busy,
  disabled,
  onCreate,
  onError,
}: {
  project: ReturnType<typeof suggestedProjects>[number];
  busy: boolean;
  disabled: boolean;
  onCreate: (key: string, title: string) => Promise<ProjectRow>;
  onError: (error: unknown) => void;
}) {
  const styles = useStyles();
  const [editing, setEditing] = useState(false);
  return (
    <View style={styles.newProject}>
      <Text style={styles.newProjectText}>
        New project: <Text style={styles.newProjectTitle}>{project.title}</Text> · {project.key} · {plural(project.count, "note")}
      </Text>
      <View style={styles.row}>
        <Button label="Edit…" size="sm" disabled={disabled} onPress={() => setEditing(true)} />
        <Button
          label="Create project"
          icon="plus"
          variant="primary"
          size="sm"
          busy={busy}
          disabled={disabled}
          onPress={() => void onCreate(project.key, project.title).catch(onError)}
        />
      </View>
      {editing ? <AddProjectModal visible initial={project} onAdd={onCreate} onClose={() => setEditing(false)} /> : null}
    </View>
  );
}

/** Compact icon action for the card bar; the label is for screen readers. */
function ActionIcon({
  icon,
  label,
  onPress,
  tone,
  active = false,
  disabled = false,
  busy = false,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  tone?: "danger";
  active?: boolean;
  disabled?: boolean;
  busy?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const inactive = disabled || busy;
  const color = tone === "danger" ? colors.danger : active ? colors.accent : colors.textSoft;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.actionIcon, pressed && { backgroundColor: colors.overlay }, inactive && { opacity: 0.45 }]}
    >
      {busy ? <Text style={styles.time}>…</Text> : <Icon name={icon} size={15} color={color} />}
    </Pressable>
  );
}

/** Expanded details: properties and body; `heading` adds title/summary for split captures (one card, several notes). */
function ItemPreview({ draft, heading }: { draft: ProposalDraft; heading: boolean }) {
  const styles = useStyles();
  const { projectName } = useWorkspace();
  const links = draft.links.filter((link) => link.enabled).length;
  const problems = draft.include ? validateDraft(draft) : [];
  return (
    <View style={{ gap: 10 }}>
      <PropertyTable>
        <PropertyRow label="type">{noteTypeLabel[draft.type]}</PropertyRow>
        <PropertyRow label="project">
          <ProjectGlyph projectKey={draft.project_key} size={13} />
          <Text style={styles.value}>{projectName(draft.project_key)}</Text>
        </PropertyRow>
        <PropertyRow label="tags">
          <TagList tags={draft.tags} />
        </PropertyRow>
        <PropertyRow label="links">
          <Text style={[styles.value, { fontFamily: monoFamily, fontSize: 12 }]}>{links > 0 ? plural(links, "link") : "—"}</Text>
        </PropertyRow>
      </PropertyTable>
      {heading ? <Text style={styles.itemTitle}>{draft.title}</Text> : null}
      {heading && draft.summary ? <Text style={styles.itemSummary}>{draft.summary}</Text> : null}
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
      <HorizontalScroll contentContainerStyle={styles.chips}>
        {NoteTypeSchema.options.map((type) => (
          <Chip key={type} label={noteTypeLabel[type]} selected={draft.type === type} onPress={() => onChange({ type })} />
        ))}
      </HorizontalScroll>
      <Text style={styles.fieldLabel}>Project</Text>
      <ProjectPicker projects={projects} value={draft.project_key} onChange={(project_key) => onChange({ project_key, new_project: null })} />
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

// Desk (Mac reading skin): rounder cards and larger card text.
const useStyles = makeStyles((colors, font) => ({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md, paddingBottom: FAB_CLEARANCE },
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
  backBar: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 },
  backText: { flex: 1, fontSize: 13.5, fontWeight: "500", color: colors.textSoft },
  group: { gap: 6 },
  groupHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2 },
  groupTitle: { fontFamily: monoFamily, fontSize: 10.5, letterSpacing: 1, color: colors.textMuted },
  groupCount: { ...font.monoSm },
  groupCard: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: cardRadius(colors), overflow: "hidden" },
  listRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 54, paddingHorizontal: space.md, paddingVertical: 8 },
  listDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  listTitle: { fontSize: colors.skin === "desk" ? 15.5 : 14, fontWeight: "500", color: colors.text },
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
    borderRadius: cardRadius(colors),
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
  },
  cardBody: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10, gap: 8 },
  meta: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 20 },
  metaProject: { flexShrink: 1, fontFamily: monoFamily, fontSize: 11.5, color: colors.textMuted },
  splitPill: {
    fontFamily: monoFamily,
    fontSize: 10.5,
    color: colors.textSoft,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
  },
  headline: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  cardTitle: { fontSize: colors.skin === "desk" ? 17 : 15.5, fontWeight: "600", lineHeight: colors.skin === "desk" ? 23 : 21, color: colors.text, letterSpacing: -0.1 },
  cardSummary: { fontSize: colors.skin === "desk" ? 15 : 13.5, lineHeight: colors.skin === "desk" ? 22 : 19, color: colors.textSoft },
  cardTags: { fontFamily: monoFamily, fontSize: 11.5, color: colors.warning },
  details: { paddingHorizontal: 14, paddingBottom: 12, gap: space.md },
  newProject: { marginHorizontal: 14, marginBottom: 12, padding: space.md, gap: space.sm, borderRadius: radius.sm, backgroundColor: colors.accentSurface },
  newProjectText: { fontSize: 13, lineHeight: 19, color: colors.textSoft },
  newProjectTitle: { fontWeight: "600", color: colors.text },
  cardError: { paddingHorizontal: 14, paddingBottom: 10 },
  actionIcon: { width: 36, height: 34, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  keep: { minWidth: 92 },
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
  itemTitle: { fontSize: colors.skin === "desk" ? 20 : 18, fontWeight: "600", lineHeight: colors.skin === "desk" ? 26 : 23, color: colors.text, letterSpacing: -0.2 },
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
    alignItems: "center",
    gap: 2,
    paddingHorizontal: 8,
    paddingVertical: 6,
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
