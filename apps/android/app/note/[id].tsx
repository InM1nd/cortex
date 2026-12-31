import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, trashDaysLeft, utf8ByteLength } from "@cortex/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Linking, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Markdown } from "../../src/components/Markdown";
import { ProjectGlyph } from "../../src/components/ProjectGlyph";
import { Badge, Button, Card, Empty, ErrorText, Field, Icon, PropertyRow, PropertyTable, Sheet, TagList, type IconName } from "../../src/components/ui";
import {
  attachmentStatusLabel,
  cardStatusLabel,
  formatBytes,
  formatDateTime,
  linkGroupLabel,
  noteStatusLabel,
  noteTypeLabel,
  plural,
  promotionLabel,
  relativeTime,
  reuseOutcomeLabel,
  type Tone,
} from "../../src/labels";
import { parseTags } from "../../src/lib/accept";
import { cacheNoteDetail, getCachedNote, uncacheNotes } from "../../src/lib/db";
import { downloadAndOpen } from "../../src/lib/files";
import { saveLatestBody, toggleMarkdownTask } from "../../src/lib/markdown";
import {
  createPromotion,
  fetchNoteDetail,
  loadPromotionTargets,
  openAttachmentUrl,
  setNoteTrashed,
  updateNote,
  type NoteDetail,
  type NoteRow,
} from "../../src/lib/notes";
import { errorMessage } from "../../src/lib/outboxSync";
import { isEnvironmentOffline, pendingDeliveryHint, type PromotionTargets } from "../../src/lib/promotion";
import { useApp, useClient } from "../../src/state/app";
import { useWorkspace } from "../../src/state/workspace";
import { makeStyles, useTheme } from "../../src/state/uiStyle";
import { toneColor, monoFamily, radius, space, touchLarge } from "../../src/theme";

export default function NoteScreen() {
  const { colors } = useTheme();
  const styles = useStyles();
  const { id, promote, edit } = useLocalSearchParams<{ id: string; promote?: string; edit?: string }>();
  const client = useClient();
  const { online } = useApp();
  const { notesVersion, bumpNotesVersion, projectName } = useWorkspace();
  const router = useRouter();
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [cached, setCached] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `?edit=1` (New note) opens straight into the editor.
  const [editing, setEditing] = useState(edit === "1");
  const [promoting, setPromoting] = useState(promote === "1");
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const insets = useSafeAreaInsets();
  // Body with checkbox taps not yet confirmed by the server; null when nothing is pending.
  const [pendingBody, setPendingBody] = useState<string | null>(null);
  const pendingBodyRef = useRef<string | null>(null);
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const taskSaveRef = useRef<Promise<void>>(Promise.resolve());
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  // The error sits at the top; the task list, links or Save button that caused it may be far below.
  useEffect(() => {
    if (error) scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [error]);

  const load = useCallback(async () => {
    try {
      if (!online) throw new Error("offline");
      const fresh = await fetchNoteDetail(client, id);
      // A read that started before a checkbox save must not bring the older version back.
      setDetail((current) => (current?.note.id === fresh.note.id && current.note.version > fresh.note.version ? current : fresh));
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
  // The first load always runs, even when the screen opens in edit mode (`?edit=1`).
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const loadedRef = useRef(false);
  loadedRef.current = detail !== null;
  useEffect(() => {
    if (!editingRef.current || !loadedRef.current) void load();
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
      // A checkbox tap still being saved would make this version stale.
      await taskSaveRef.current;
      const current = detailRef.current ?? detail;
      const updated = await updateNote(client, current.note.id, current.note.version, patch);
      if (!updated) {
        // `load` clears the error, so the message goes after it.
        await load();
        setError("This note was changed on another device. The latest version is loaded; please redo your edit.");
        return;
      }
      const next = { ...current, note: updated };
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

  const showPendingBody = (body: string | null) => {
    pendingBodyRef.current = body;
    setPendingBody(body);
  };

  // Optimistic: the tap shows at once and `saveLatestBody` catches the server up. On failure the box flips back.
  const toggleTask = (taskIndex: number) => {
    const start = detailRef.current;
    if (!start) return;
    const saving = pendingBodyRef.current !== null;
    showPendingBody(toggleMarkdownTask(pendingBodyRef.current ?? start.note.body_md, taskIndex));
    if (!saving) taskSaveRef.current = saveTasks(start);
  };

  const saveTasks = async (start: NoteDetail) => {
    setError(null);
    let failure: string | null = null;
    try {
      const saved = await saveLatestBody<NoteRow>(
        start.note,
        () => pendingBodyRef.current ?? start.note.body_md,
        (note, body_md) => updateNote(client, note.id, note.version, { body_md }),
        (note) => {
          const next = { ...(detailRef.current ?? start), note };
          detailRef.current = next;
          setDetail(next);
          void cacheNoteDetail(next);
        },
      );
      if (saved) {
        bumpNotesVersion();
      } else {
        // Not under an open editor: its text is based on the old version, so its own save must report the conflict.
        if (!editingRef.current) await load();
        failure = "This note was changed on another device, so the task was not saved. Please tick it again.";
      }
    } catch (e) {
      failure = `Task not saved: ${errorMessage(e)}`;
    }
    showPendingBody(null);
    if (failure) setError(failure);
  };

  // Trash right away, no confirm: Trash itself is the undo (restore from the Notes tab's Trash chip).
  const setTrashed = async (trashed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await setNoteTrashed(client, id, trashed);
      bumpNotesVersion();
      if (!trashed) return;
      await uncacheNotes([id]);
      router.back();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!detail) {
    return <View style={styles.root}>{error ? <Empty icon="alert-triangle" title="Could not open" hint={error} /> : null}</View>;
  }
  const { note } = detail;
  const archived = note.status === "archived";
  const done = note.status === "done";
  const trashed = note.deleted_at !== null;
  const latestPromotion = detail.promotions[0];
  const outcome = reuseOutcomeLabel(note);
  const implementedBy = detail.links.filter((link) => link.kind === "implements" && link.direction === "in");
  const pendingHint = latestPromotion ? pendingDeliveryHint(latestPromotion, detail.environments ?? [], formatDateTime) : null;
  const delivery: { text: string; tone: Tone }[] = [];
  if (latestPromotion?.error) delivery.push({ text: `Board delivery failed: ${latestPromotion.error}`, tone: "danger" });
  if (latestPromotion?.card_status === "cancelled") delivery.push({ text: "Cancelled on board. The note keeps its status.", tone: "danger" });
  if (pendingHint) delivery.push({ text: pendingHint, tone: "warning" });
  const source = [note.source.repo_key, note.source.path, note.source.symbol, note.source.commit?.slice(0, 10)].filter(Boolean);

  return (
    <View style={styles.root}>
      <Stack.Screen
        options={{
          headerTitle: () => (
            <View style={styles.headerTitle}>
              <ProjectGlyph projectKey={note.project_key} size={14} />
              <Text style={styles.headerText} numberOfLines={1}>
                {projectName(note.project_key)}
              </Text>
            </View>
          ),
        }}
      />
      <ScrollView
        ref={scrollRef}
        // The dock covers the system bar inset, but it is hidden while editing.
        contentContainerStyle={[styles.content, editing && { paddingBottom: space.xxl + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} enabled={!editing} onRefresh={() => void refresh()} tintColor={colors.accent} />
        }
      >
        {cached ? (
          <View style={styles.cached}>
            <Icon name="cloud-off" size={12} color={colors.warning} />
            <Text style={styles.cachedText}>offline · saved copy, editing disabled</Text>
          </View>
        ) : null}
        {error ? <ErrorText>{error}</ErrorText> : null}
        {delivery.map((item) => (
          <View
            key={item.text}
            accessibilityRole={item.tone === "danger" ? "alert" : undefined}
            style={[styles.alert, { backgroundColor: item.tone === "danger" ? colors.dangerSurface : colors.warningSurface }]}
          >
            <Icon name="layers" size={14} color={toneColor(colors, item.tone)} />
            <Text style={[styles.alertText, { color: toneColor(colors, item.tone) }]}>{item.text}</Text>
          </View>
        ))}
        {trashed ? (
          <View style={styles.cached}>
            <Icon name="trash-2" size={12} color={colors.warning} />
            <Text style={styles.cachedText}>in Trash · deleted for good in {plural(trashDaysLeft(note.deleted_at ?? ""), "day")}</Text>
          </View>
        ) : null}

        {editing ? (
          <EditForm
            note={pendingBody === null ? note : { ...note, body_md: pendingBody }}
            busy={busy}
            onCancel={() => setEditing(false)}
            onSave={(patch) => void save(patch)}
          />
        ) : (
          <>
            <View style={{ gap: 6 }}>
              <Text style={styles.title} selectable>
                {note.title}
              </Text>
              {note.summary ? <Text style={styles.summary}>{note.summary}</Text> : null}
            </View>
            {outcome ? (
              <View style={styles.lifecycle}>
                <View style={styles.lifecycleHead}>
                  <Badge label={outcome.text} color={toneColor(colors, outcome.tone)} />
                  <View style={styles.flex} />
                  {done ? <Button label="Mark active" size="sm" disabled={cached} busy={busy} onPress={() => void save({ status: "active" })} /> : null}
                </View>
                {note.reuse_status === "proven" && implementedBy.length > 0 ? (
                  <View style={{ gap: 2 }}>
                    <Text style={styles.itemMeta}>Implemented by</Text>
                    {implementedBy.map((link) => (
                      <Pressable
                        key={link.id}
                        accessibilityRole="link"
                        style={({ pressed }) => [styles.linkRow, pressed && { backgroundColor: colors.rowHover }]}
                        onPress={() => router.push({ pathname: "/note/[id]", params: { id: link.id } })}
                      >
                        <Text style={styles.link}>{link.title}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
                {done ? <Text style={styles.itemMeta}>Hidden from the live feed; kept as project history.</Text> : null}
              </View>
            ) : null}
            <PropertyTable>
              <PropertyRow label="type">{noteTypeLabel[note.type]}</PropertyRow>
              <PropertyRow label="project">
                <ProjectGlyph projectKey={note.project_key} size={13} />
                <Text style={[styles.value, styles.shrink]}>{projectName(note.project_key)}</Text>
              </PropertyRow>
              <PropertyRow label="tags">
                <TagList tags={note.tags} />
              </PropertyRow>
              <PropertyRow label="meta">
                <Text style={[styles.mono, styles.shrink]}>
                  ~{note.token_estimate} tok · v{note.version} · {relativeTime(note.updated_at)}
                </Text>
              </PropertyRow>
              {archived || done || note.stale ? (
                <PropertyRow label="status">
                  {note.stale ? <Icon name="alert-triangle" size={12} color={colors.warning} /> : null}
                  <Text style={[styles.mono, styles.shrink, { color: note.stale ? colors.warning : colors.textMuted }]}>
                    {[archived || done ? noteStatusLabel[note.status].toLowerCase() : null, note.stale ? "stale" : null].filter(Boolean).join(" · ")}
                  </Text>
                </PropertyRow>
              ) : null}
              {latestPromotion ? (
                <PropertyRow label="board">
                  <Text style={[styles.mono, styles.shrink, { color: toneColor(colors, promotionLabel[latestPromotion.status].tone) }]}>
                    {promotionLabel[latestPromotion.status].text}
                    {latestPromotion.card_status ? ` · ${cardStatusLabel(latestPromotion.card_status).text}` : ""}
                  </Text>
                </PropertyRow>
              ) : null}
              {source.length > 0 ? (
                <PropertyRow label="source">
                  <Text style={[styles.mono, styles.shrink]} selectable>
                    {source.join("\n")}
                  </Text>
                </PropertyRow>
              ) : null}
            </PropertyTable>
            <View style={styles.body}>
              <Markdown
                source={(pendingBody ?? note.body_md) || "_Empty_"}
                onToggleTask={cached || busy ? undefined : toggleTask}
              />
            </View>
          </>
        )}

        {detail.attachments.length > 0 ? (
          <Section title="Attachments" count={detail.attachments.length}>
            <View style={styles.list}>
              {detail.attachments.map((attachment, index) => {
                const status = attachmentStatusLabel[attachment.status];
                return (
                  <Pressable
                    key={attachment.id}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.listRow, index > 0 && styles.listDivider, pressed && { backgroundColor: colors.rowHover }]}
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
                    <Icon name="paperclip" size={15} color={colors.textMuted} />
                    <View style={styles.listText}>
                      <Text style={styles.itemTitle} numberOfLines={2} ellipsizeMode="middle">
                        {attachment.filename}
                      </Text>
                      <Text style={styles.itemMeta}>
                        {formatBytes(attachment.bytes)} · <Text style={{ color: toneColor(colors, status.tone) }}>{status.text}</Text>
                      </Text>
                      {attachment.summary ? <Text style={styles.itemDetail}>{attachment.summary}</Text> : null}
                      {attachment.error ? <ErrorText>{attachment.error}</ErrorText> : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </Section>
        ) : null}

        {detail.links.length > 0 ? (
          <Section title="Connections" count={detail.links.length}>
            <View style={styles.list}>
              {detail.links.map((link, index) => (
                <Pressable
                  key={`${link.id}-${link.kind}-${link.direction}`}
                  accessibilityRole="link"
                  style={({ pressed }) => [styles.listRow, index > 0 && styles.listDivider, pressed && { backgroundColor: colors.rowHover }]}
                  onPress={() => router.push({ pathname: "/note/[id]", params: { id: link.id } })}
                >
                  <Icon name={link.direction === "out" ? "arrow-up-right" : "arrow-down-left"} size={15} color={colors.textMuted} />
                  <View style={styles.listText}>
                    <Text style={styles.itemMeta}>{linkGroupLabel(link.kind, link.direction)}</Text>
                    <Text style={styles.itemTitle}>{link.title}</Text>
                  </View>
                  <Icon name="chevron-right" size={16} color={colors.textFaint} />
                </Pressable>
              ))}
            </View>
          </Section>
        ) : null}

        {detail.promotions.length > 0 ? (
          <Section title="Tandem board" count={detail.promotions.length}>
            {detail.promotions.map((promotion) => {
              const label = promotionLabel[promotion.status];
              const labelColor = toneColor(colors, label.tone);
              return (
                <Card key={promotion.id} style={styles.boardCard}>
                  <View style={styles.itemHead}>
                    <Icon name="layers" size={14} color={labelColor} />
                    <Text style={[styles.itemTitle, styles.flex]} numberOfLines={1}>
                      {promotion.card_status ? `Card · ${cardStatusLabel(promotion.card_status).text}` : "Tandem card"}
                    </Text>
                    <Badge label={label.text} color={labelColor} />
                  </View>
                  <Text style={styles.boardMeta} numberOfLines={1} ellipsizeMode="middle">
                    {promotion.environment_key} · {relativeTime(promotion.created_at)}
                  </Text>
                  {promotion.error ? <ErrorText>{promotion.error}</ErrorText> : null}
                </Card>
              );
            })}
          </Section>
        ) : null}
      </ScrollView>

      {!editing ? (
        <View style={[styles.dock, { paddingBottom: space.md + insets.bottom }]}>
          <Button label="Edit" icon="edit-2" style={styles.dockButton} disabled={cached} onPress={() => setEditing(true)} />
          {trashed || archived ? (
            <Button
              label="Restore"
              variant="primary"
              icon="rotate-ccw"
              style={[styles.dockButton, styles.flex]}
              disabled={cached}
              busy={busy}
              accessibilityLabel={trashed ? "Restore from Trash" : "Restore from archive"}
              onPress={() => void (trashed ? setTrashed(false) : save({ status: "active" }))}
            />
          ) : (
            <Button
              label="To board"
              variant="primary"
              icon="arrow-up-right"
              style={[styles.dockButton, styles.flex]}
              disabled={cached}
              onPress={() => setPromoting(true)}
            />
          )}
          <Button
            label="More"
            icon="more-horizontal"
            style={styles.dockButton}
            disabled={cached}
            busy={busy}
            accessibilityLabel="More actions"
            onPress={() => setMenu(true)}
          />
        </View>
      ) : null}

      <Sheet visible={menu} onClose={() => setMenu(false)}>
        <Text style={styles.sectionTitle}>NOTE ACTIONS</Text>
        <View>
          {trashed || archived ? (
            <ActionRow
              icon="arrow-up-right"
              label="Send to board"
              hint="Create a Tandem card from this note"
              disabled={cached || busy}
              onPress={() => {
                setMenu(false);
                setPromoting(true);
              }}
            />
          ) : (
            <ActionRow
              icon="archive"
              label="Archive"
              hint="Hide from the feed, keep the note"
              disabled={cached || busy}
              onPress={() => {
                setMenu(false);
                void save({ status: "archived" });
              }}
            />
          )}
          {trashed ? null : (
            <View style={styles.dangerGroup}>
              <ActionRow
                icon="trash-2"
                label="Move to Trash"
                hint="Can be restored from Trash"
                danger
                disabled={cached || busy}
                onPress={() => {
                  setMenu(false);
                  void setTrashed(true);
                }}
              />
            </View>
          )}
        </View>
        <Button label="Close" variant="ghost" onPress={() => setMenu(false)} />
      </Sheet>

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

function ActionRow({
  icon,
  label,
  hint,
  danger = false,
  disabled,
  onPress,
}: {
  icon: IconName;
  label: string;
  hint: string;
  danger?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.rowActive }, disabled && { opacity: 0.4 }]}
    >
      <Icon name={icon} size={17} color={danger ? colors.danger : colors.textMuted} />
      <View style={styles.listText}>
        <Text style={[styles.actionLabel, danger && { color: colors.danger }]}>{label}</Text>
        <Text style={styles.actionHint}>{hint}</Text>
      </View>
    </Pressable>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle}>{title.toUpperCase()}</Text>
        <Text style={styles.itemMeta}>{count}</Text>
      </View>
      {children}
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
  const styles = useStyles();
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
      <Field label="Tags" value={tags} onChangeText={setTags} autoCapitalize="none" placeholder="comma-separated" />
      <Field
        label="Body"
        hint={`${bodyBytes}/${MAX_NOTE_BYTES} B`}
        error={bodyBytes > MAX_NOTE_BYTES}
        value={body}
        onChangeText={setBody}
        multiline
        mono
        style={{ minHeight: 240 }}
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
  const { colors, font } = useTheme();
  const styles = useStyles();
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
    <Sheet visible={visible} onClose={onClose}>
      <Text style={font.heading}>Send to Tandem board</Text>
      <View style={styles.headerTitle}>
        <ProjectGlyph projectKey={note.project_key} size={13} />
        <Text style={styles.mono}>{note.project_key ?? "no project"}</Text>
      </View>
      {targets === null && !error ? <Text style={styles.mono}>Loading environments…</Text> : null}
      {targets?.kind === "no-project" ? (
        <Text style={font.bodySoft}>
          This note has no project with a repository. Assign a project (not "Shared") to send a card to the board.
        </Text>
      ) : null}
      {targets?.kind === "not-synced" ? (
        <Text style={font.bodySoft}>
          No Tandem connector has reported this repository yet. Open the project in Tandem on the right machine; the environment
          will appear here after it syncs.
        </Text>
      ) : null}
      {targets?.kind === "ok" ? (
        <View style={styles.list}>
          {targets.environments.map((env, index) => (
            <Pressable
              key={env.environment_key}
              accessibilityRole="button"
              disabled={busy !== null}
              onPress={() => void send(env.environment_key)}
              style={({ pressed }) => [styles.listRow, index > 0 && styles.listDivider, pressed && { backgroundColor: colors.rowActive }]}
            >
              <Icon name="monitor" size={14} color={colors.textMuted} />
              <View style={styles.listText}>
                <Text style={styles.itemTitle}>{env.label ?? env.environment_key}</Text>
                <Text style={styles.itemMeta}>
                  {env.environment_key}
                  {env.last_seen ? ` · seen ${relativeTime(env.last_seen)}` : ""}
                </Text>
                {isEnvironmentOffline(env.last_seen) ? (
                  <Text style={[styles.itemMeta, { color: colors.warning }]}>Offline · the card is created when Tandem is back</Text>
                ) : null}
              </View>
              <Text style={[styles.itemMeta, { color: colors.text }]}>{busy === env.environment_key ? "…" : "send"}</Text>
              <Icon name="arrow-up-right" size={14} color={colors.text} />
            </Pressable>
          ))}
        </View>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
      <Button label="Close" variant="ghost" onPress={onClose} />
    </Sheet>
  );
}

const useStyles = makeStyles((colors, font) => ({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xxl },
  headerTitle: { flexDirection: "row", alignItems: "center", gap: 8 },
  headerText: { fontSize: 15, fontWeight: "600", color: colors.chromeText },
  cached: { flexDirection: "row", alignItems: "center", gap: 6 },
  cachedText: { fontFamily: monoFamily, fontSize: 11, color: colors.warning },
  title: { fontSize: 22, fontWeight: "700", lineHeight: 28, letterSpacing: -0.3, color: colors.text },
  summary: { fontSize: 14.5, lineHeight: 21, color: colors.textMuted },
  value: { fontSize: 13, lineHeight: 19, color: colors.textSoft },
  mono: { fontFamily: monoFamily, fontSize: 12, lineHeight: 19, color: colors.textMuted, fontVariant: ["tabular-nums"] },
  body: { paddingTop: 2 },
  section: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.md, gap: 2 },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 },
  sectionTitle: { fontFamily: monoFamily, fontSize: 10.5, letterSpacing: 1, color: colors.textMuted },
  itemHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  itemTitle: { fontSize: 14, lineHeight: 20, fontWeight: "500", color: colors.text },
  itemMeta: { fontFamily: monoFamily, fontSize: 11, lineHeight: 16, color: colors.textMuted },
  // RN rows don't shrink children by default (flexShrink 0): long values must, or they push past the screen edge.
  shrink: { flexShrink: 1 },
  boardCard: { padding: space.md, gap: 4, marginTop: 4 },
  boardMeta: { fontFamily: monoFamily, fontSize: 11, color: colors.textMuted, paddingLeft: 22 },
  itemDetail: { fontSize: 12.5, lineHeight: 17, color: colors.textMuted },
  dock: {
    flexDirection: "row",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.chrome,
  },
  dockButton: { minHeight: touchLarge },
  action: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56, paddingVertical: 8, paddingHorizontal: 4, borderRadius: radius.sm },
  actionLabel: { fontSize: 15, lineHeight: 20, fontWeight: "500", color: colors.text },
  actionHint: { fontSize: 12.5, lineHeight: 17, color: colors.textMuted },
  dangerGroup: { borderTopWidth: 1, borderTopColor: colors.input, marginTop: space.sm, paddingTop: space.sm },
  inlineRow: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  list: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.surface, overflow: "hidden" },
  listRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: space.md, paddingVertical: 10, minHeight: 52 },
  listText: { flex: 1, minWidth: 0, gap: 2 },
  listDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  alert: { flexDirection: "row", alignItems: "flex-start", gap: 8, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10 },
  alertText: { flex: 1, fontSize: 13, lineHeight: 18 },
  lifecycle: { gap: 6, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.surface, padding: space.md },
  lifecycleHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  linkRow: { minHeight: 44, justifyContent: "center", borderRadius: radius.sm },
  link: { fontSize: 14, lineHeight: 20, color: colors.accent },
}));
