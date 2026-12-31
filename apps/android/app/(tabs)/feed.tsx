import { SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Platform, Pressable, RefreshControl, ScrollView, SectionList, Text, TextInput, View } from "react-native";
import { CaptureFab, FAB_CLEARANCE } from "../../src/components/CaptureFab";
import { OutboxBanner } from "../../src/components/OutboxBanner";
import { ProjectEditor } from "../../src/components/ProjectEditor";
import { ProjectGlyph } from "../../src/components/ProjectGlyph";
import { AddProjectModal } from "../../src/components/ProjectPicker";
import { ProjectFilter, TypeFilter } from "../../src/components/ProjectFilter";
import { Button, Chip, Empty, ErrorText, Icon, IconButton, OptionRow, SectionTitle, Sheet, type IconName } from "../../src/components/ui";
import { cardStatusLabel, groupNotes, plural, promotionLabel, relativeTime, reuseOutcomeLabel, type NoteGroup } from "../../src/labels";
import { cacheFeedNotes, searchCachedNotes, uncacheNotes } from "../../src/lib/db";
import {
  createNote,
  fetchFeed,
  fetchTrash,
  isOnBoard,
  NO_PROJECT_FILTER,
  type FeedFilter,
  type FeedNote,
  type NoteLifecycle,
  type ProjectRow,
} from "../../src/lib/notes";
import { errorMessage } from "../../src/lib/outboxSync";
import { useApp, useClient } from "../../src/state/app";
import { makeStyles, useTheme } from "../../src/state/uiStyle";
import { useWorkspace } from "../../src/state/workspace";
import { monoFamily, radius, space, toneColor, type NotesDensity, type NotesGrouping } from "../../src/theme";
import { HorizontalScroll } from "../../src/components/HorizontalScroll";

type Sort = "edited" | "title";

const RECENT_PROJECTS = 4;

const SORTS: readonly { value: Sort; label: string; icon: IconName }[] = [
  { value: "edited", label: "Last edited", icon: "clock" },
  { value: "title", label: "Title A–Z", icon: "type" },
];
const GROUPINGS: readonly { value: NotesGrouping; label: string; icon: IconName }[] = [
  { value: "date", label: "Date", icon: "calendar" },
  { value: "project", label: "Project", icon: "folder" },
  { value: "type", label: "Type", icon: "tag" },
  { value: "none", label: "None", icon: "minus" },
];
type StatusFilterValue = "archive" | "board" | NoteLifecycle;
/** `null` = Active, the default list. */
const STATUSES: readonly { value: StatusFilterValue | null; label: string; icon: IconName }[] = [
  { value: null, label: "Active", icon: "activity" },
  { value: "archive", label: "Archive", icon: "archive" },
  { value: "board", label: "On board", icon: "layers" },
  { value: "done", label: "Done", icon: "check-circle" },
  { value: "proven", label: "Proven", icon: "award" },
  { value: "review", label: "Needs reuse review", icon: "help-circle" },
];
const DENSITIES: readonly { value: NotesDensity; label: string; icon: IconName }[] = [
  { value: "detailed", label: "Detailed", icon: "align-left" },
  { value: "compact", label: "Compact", icon: "list" },
];

export default function FeedScreen() {
  const client = useClient();
  const { online } = useApp();
  const router = useRouter();
  const params = useLocalSearchParams<{ project?: string }>();
  const { colors, notesDensity: density, notesGrouping: grouping, setUiStyle } = useTheme();
  const styles = useStyles();
  const { projects, projectName, notesVersion, bumpNotesVersion } = useWorkspace();
  const [query, setQuery] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [type, setType] = useState<NoteType | null>(null);
  const [status, setStatus] = useState<StatusFilterValue | null>(null);
  const includeArchived = status === "archive";
  const onBoard = status === "board";
  const lifecycle = status === "archive" || status === "board" ? null : status;
  const [sort, setSort] = useState<Sort>("edited");
  const [menu, setMenu] = useState(false);
  const [notes, setNotes] = useState<FeedNote[]>([]);
  /** False until the first answer, so an empty list is not mistaken for "Nothing found". */
  const [loaded, setLoaded] = useState(false);
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [offline, setOffline] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trashCount, setTrashCount] = useState(0);
  const requestId = useRef(0);
  // "No project" asks the server for everything and narrows below.
  const serverProject = project === NO_PROJECT_FILTER ? null : project;
  // Browsing filters type locally so the type sheet can count every type; search (top 50) filters on the server.
  const serverType = query.trim() ? type : null;

  // A project tapped on the Projects tab arrives as `?project=`; consume it so picking "All" later sticks.
  useEffect(() => {
    if (!params.project) return;
    setProject(params.project);
    router.setParams({ project: undefined });
  }, [params.project, router]);

  const load = useCallback(
    async (filter: FeedFilter) => {
      const id = ++requestId.current;
      let rows: FeedNote[];
      let fromCache = false;
      try {
        if (!online) throw new Error("offline");
        let trash: Awaited<ReturnType<typeof fetchTrash>>;
        [rows, trash] = await Promise.all([fetchFeed(client, filter), fetchTrash(client)]);
        void cacheFeedNotes(rows);
        // Notes trashed on any device leave the offline cache too.
        void uncacheNotes(trash.map((note) => note.id));
        setTrashCount(trash.length);
      } catch {
        rows = await searchCachedNotes(filter);
        fromCache = true;
      }
      if (id !== requestId.current) return; // a newer query already answered
      setNotes(rows);
      setOffline(fromCache);
      setLoaded(true);
      // Unfiltered rows come newest first; filtered ones would hide the other projects.
      if (!filter.query.trim() && !filter.project && !filter.type && !filter.includeArchived && !filter.lifecycle) {
        const keys = new Set(rows.flatMap((note) => note.project_key ?? []));
        keys.delete(SHARED_PROJECT_KEY);
        setRecentProjects([...keys].slice(0, RECENT_PROJECTS));
      }
    },
    [client, online],
  );

  // Debounced so typing does not fire a request per keystroke. Also re-runs when `online` flips (via `load`)
  // and on realtime/local note changes (`notesVersion`); old rows stay visible until new ones arrive.
  useEffect(() => {
    const timer = setTimeout(() => void load({ query, project: serverProject, type: serverType, includeArchived, lifecycle }), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, notesVersion, query, serverProject, serverType, includeArchived, lifecycle]);

  const filterRef = useRef<FeedFilter>({ query, project: serverProject, type: serverType, includeArchived, lifecycle });
  filterRef.current = { query, project: serverProject, type: serverType, includeArchived, lifecycle };
  useFocusEffect(
    useCallback(() => {
      void load(filterRef.current);
    }, [load]),
  );

  // Android back leaves the project filter first; only then the screen.
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android" || project === null) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        setProject(null);
        return true;
      });
      return () => sub.remove();
    }, [project]),
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load({ query, project: serverProject, type: serverType, includeArchived, lifecycle });
    setRefreshing(false);
  }, [load, query, serverProject, serverType, includeArchived, lifecycle]);

  const newNote = async () => {
    setCreating(true);
    setError(null);
    try {
      const created = await createNote(client, serverProject);
      bumpNotesVersion();
      router.push({ pathname: "/note/[id]", params: { id: created.id, edit: "1" } });
    } catch (e) {
      setError(online ? errorMessage(e) : "Offline: new notes need a connection");
    } finally {
      setCreating(false);
    }
  };

  // Search results keep their relevance order; browsing sorts and groups like the Mac Notes view.
  const searching = query.trim().length > 0;
  const browsingAll = !searching && project === null && type === null && status === null;
  const filtered = notes.filter(
    (note) => (project !== NO_PROJECT_FILTER || note.project_key === null) && (!onBoard || isOnBoard(note)),
  );
  const typeCounts = new Map<NoteType, number>();
  for (const note of filtered) typeCounts.set(note.type, (typeCounts.get(note.type) ?? 0) + 1);
  const visible = type === null ? filtered : filtered.filter((note) => note.type === type);
  const sorted = sort === "title" ? [...visible].sort((a, b) => a.title.localeCompare(b.title)) : visible;
  // A project's Shared notes (harvested from its repo) get their own section after the project's notes.
  const isFromShared = (note: FeedNote) => serverProject !== null && serverProject !== SHARED_PROJECT_KEY && note.project_key !== serverProject;
  const own = sorted.filter((note) => !isFromShared(note));
  const fromShared = sorted.filter(isFromShared);
  const sections: (NoteGroup<FeedNote> & { data: FeedNote[] })[] = [
    ...(searching ? [{ key: "results", title: "Results", notes: own }] : groupNotes(own, grouping, undefined, projectName)),
    ...(fromShared.length > 0 ? [{ key: "from-shared", title: "From this project in Shared", projectKey: SHARED_PROJECT_KEY, notes: fromShared }] : []),
  ].map((group) => ({ ...group, data: group.notes }));
  const selectedProject = projects.find((p) => p.key === project && p.key !== SHARED_PROJECT_KEY) ?? null;
  const sortLabel = SORTS.find((s) => s.value === sort)?.label ?? "";
  const viewLabel = `${sortLabel} · ${grouping === "none" ? "no groups" : `by ${grouping}`}`;

  const header = (
    <View style={styles.header}>
      <OutboxBanner />
      <View style={styles.searchRow}>
        <View style={styles.search}>
          <Icon name="search" size={15} color={colors.textFaint} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search notes"
            placeholderTextColor={colors.textFaint}
            selectionColor={colors.accent}
            style={styles.searchInput}
            returnKeyType="search"
            accessibilityLabel="Search"
          />
          {query ? <IconButton icon="x" size={28} accessibilityLabel="Clear search" onPress={() => setQuery("")} /> : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New note"
          disabled={creating}
          onPress={() => void newNote()}
          style={({ pressed }) => [styles.newButton, pressed && { backgroundColor: colors.overlay }, creating && { opacity: 0.5 }]}
        >
          {/* Neutral: the accent `+` (CaptureFab) is the one primary action on this screen. */}
          <Icon name="file-plus" size={17} color={colors.textSoft} />
        </Pressable>
      </View>
      {error ? <ErrorText>{error}</ErrorText> : null}
      {browsingAll && recentProjects.length > 0 ? (
        <View>
          <SectionTitle aside={<Button label="All projects" variant="ghost" size="sm" onPress={() => router.navigate("/projects")} />}>Projects</SectionTitle>
          <HorizontalScroll contentContainerStyle={styles.chips}>
            {recentProjects.map((key) => (
              <Chip key={key} label={projectName(key)} leading={<ProjectGlyph projectKey={key} size={13} />} onPress={() => setProject(key)} />
            ))}
          </HorizontalScroll>
        </View>
      ) : null}
      <View style={styles.filterRow}>
        <ProjectFilter projects={projects} value={project} onChange={setProject} onAdd={() => setAdding(true)} />
        <TypeFilter value={type} onChange={setType} counts={typeCounts} />
        <StatusFilter value={status} onChange={setStatus} trashCount={trashCount} onOpenTrash={() => router.push("/trash")} />
        {selectedProject ? (
          <IconButton icon="edit-2" accessibilityLabel={`Edit ${projectName(selectedProject.key)}`} onPress={() => setEditingProject(selectedProject)} />
        ) : null}
      </View>
      {offline ? (
        <View style={styles.offline}>
          <Icon name="cloud-off" size={12} color={colors.warning} />
          <Text style={styles.offlineText}>offline · showing local cache</Text>
        </View>
      ) : null}
      <View style={styles.viewBar}>
        <Text style={styles.count}>{loaded ? plural(visible.length, "note") : ""}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`View options: ${viewLabel}`}
          onPress={() => setMenu(true)}
          style={({ pressed }) => [styles.viewPill, pressed && { backgroundColor: colors.rowHover }]}
        >
          <Icon name="sliders" size={12} color={colors.textMuted} />
          <Text style={styles.viewPillText} numberOfLines={1}>
            {viewLabel}
          </Text>
          <Icon name="chevron-down" size={13} color={colors.textMuted} />
        </Pressable>
      </View>
    </View>
  );

  return (
    <>
      <SectionList
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ paddingBottom: FAB_CLEARANCE }}
        sections={sections}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        stickySectionHeadersEnabled
        renderSectionHeader={({ section }) =>
          !searching && grouping === "none" && section.key !== "from-shared" ? null : (
            <View style={styles.groupHeader}>
              {section.projectKey !== undefined ? <ProjectGlyph projectKey={section.projectKey} size={12} /> : null}
              <Text style={styles.groupTitle}>{section.title.toUpperCase()}</Text>
              <Text style={styles.groupCount}>{section.data.length}</Text>
            </View>
          )
        }
        ListEmptyComponent={
          loaded ? (
            <Empty icon="file-text" title="Nothing found" hint={query || status !== null ? "Try a different search or filters" : "Kept notes show up here"} />
          ) : (
            <></>
          )
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <NoteRow note={item} density={density} onPress={() => router.push({ pathname: "/note/[id]", params: { id: item.id } })} />
        )}
      />
      <CaptureFab />
      <AddProjectModal visible={adding} onClose={() => setAdding(false)} />
      <ProjectEditor project={editingProject} onClose={() => setEditingProject(null)} />
      <Sheet visible={menu} onClose={() => setMenu(false)}>
        <ScrollView style={{ maxHeight: 600 }} contentContainerStyle={{ gap: 2 }}>
          <Text style={styles.menuTitle}>SORT BY</Text>
          {SORTS.map((option) => (
            <OptionRow key={option.value} label={option.label} icon={option.icon} selected={sort === option.value} onPress={() => setSort(option.value)} />
          ))}
          <Text style={styles.menuTitle}>GROUP BY</Text>
          {GROUPINGS.map((option) => (
            <OptionRow
              key={option.value}
              label={option.label}
              icon={option.icon}
              selected={grouping === option.value}
              onPress={() => setUiStyle({ notesGrouping: option.value })}
            />
          ))}
          <Text style={styles.menuTitle}>DENSITY</Text>
          {DENSITIES.map((option) => (
            <OptionRow
              key={option.value}
              label={option.label}
              icon={option.icon}
              selected={density === option.value}
              onPress={() => setUiStyle({ notesDensity: option.value })}
            />
          ))}
        </ScrollView>
      </Sheet>
    </>
  );
}

/** Status filter, same pill + sheet as the project and type filters; Trash opens its own screen. */
function StatusFilter({
  value,
  onChange,
  trashCount,
  onOpenTrash,
}: {
  value: StatusFilterValue | null;
  onChange: (value: StatusFilterValue | null) => void;
  trashCount: number;
  onOpenTrash: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const current = STATUSES.find((option) => option.value === value) ?? STATUSES[0]!;

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Status filter: ${current.label}`}
        onPress={() => setOpen(true)}
        hitSlop={{ top: 5, bottom: 5 }}
        style={({ pressed }) => [styles.filterPill, value !== null && { borderColor: colors.accent }, pressed && { backgroundColor: colors.rowHover }]}
      >
        <Icon name={current.icon} size={13} color={colors.textMuted} />
        <Text style={styles.filterPillText} numberOfLines={1}>
          {current.label}
        </Text>
        <Icon name="chevron-down" size={14} color={colors.textMuted} />
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)}>
        <Text style={styles.sheetTitle}>STATUS</Text>
        <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 2 }}>
          {STATUSES.map((option) => (
            <OptionRow
              key={option.label}
              label={option.label}
              icon={option.icon}
              selected={value === option.value}
              onPress={() => {
                onChange(option.value);
                setOpen(false);
              }}
            />
          ))}
          <OptionRow
            label="Trash"
            icon="trash-2"
            selected={false}
            {...(trashCount > 0 ? { count: trashCount } : {})}
            onPress={() => {
              setOpen(false);
              onOpenTrash();
            }}
          />
        </ScrollView>
      </Sheet>
    </>
  );
}

function NoteRow({ note, density, onPress }: { note: FeedNote; density: NotesDensity; onPress: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const { projectName } = useWorkspace();
  const promotion = note.promotion ? promotionLabel[note.promotion.status] : null;
  const promotionColor = promotion ? toneColor(colors, promotion.tone) : colors.textFaint;
  const archived = note.status === "archived";
  const outcome = reuseOutcomeLabel(note);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={note.title}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.rowHover }, archived && { opacity: 0.55 }]}
    >
      <View style={styles.rowHead}>
        <ProjectGlyph projectKey={note.project_key} size={12} />
        {note.stale ? <Icon name="alert-triangle" size={12} color={colors.warning} /> : null}
        <Text style={styles.title} numberOfLines={1}>
          {note.title}
        </Text>
        {density === "compact" ? <Text style={styles.metaInline}>{note.type}</Text> : null}
        <Text style={styles.time}>{relativeTime(note.updated_at)}</Text>
      </View>
      {density === "detailed" ? (
        <View style={styles.indent}>
          {note.summary ? (
            <Text style={styles.summary} numberOfLines={2}>
              {note.summary}
            </Text>
          ) : null}
          <View style={styles.metaRow}>
            <Text style={styles.meta}>
              {note.type} · {projectName(note.project_key)}
              {note.project_key === SHARED_PROJECT_KEY && note.origin_repo ? ` · from ${projectName(note.origin_repo)}` : ""} · ~{note.token_estimate} tok
            </Text>
            {note.attachment_count > 0 ? (
              <View style={styles.metaItem}>
                <Icon name="paperclip" size={10} color={colors.textFaint} />
                <Text style={styles.meta}>{note.attachment_count}</Text>
              </View>
            ) : null}
            {promotion ? (
              <View style={styles.metaItem}>
                <Icon name="layers" size={10} color={promotionColor} />
                <Text style={[styles.meta, { color: promotionColor }]}>
                  {note.promotion?.card_status ? cardStatusLabel(note.promotion.card_status).text : promotion.text}
                </Text>
              </View>
            ) : null}
            {archived ? <Text style={styles.meta}>archived</Text> : null}
            {outcome ? <Text style={[styles.meta, { color: toneColor(colors, outcome.tone) }]}>{outcome.text}</Text> : null}
          </View>
        </View>
      ) : null}
    </Pressable>
  );
}

const useStyles = makeStyles((colors, font) => ({
  newButton: {
    width: 40,
    height: 40,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.input,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  viewBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm, marginTop: 2 },
  count: { ...font.mono, color: colors.textMuted },
  viewPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    maxWidth: "70%",
  },
  viewPillText: { fontSize: 12.5, fontWeight: "500", color: colors.textSoft },
  menuTitle: { fontFamily: monoFamily, fontSize: 10.5, letterSpacing: 1, color: colors.textFaint, marginTop: space.md, marginBottom: 2 },
  header: { gap: 10, padding: space.lg, paddingBottom: space.sm },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  search: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 40,
    paddingLeft: space.md,
    paddingRight: 6,
    borderRadius: colors.skin === "desk" ? radius.pill : radius.sm,
    // Desk: a white field on the gray canvas (the input gray would vanish there).
    backgroundColor: colors.skin === "desk" ? colors.surface : colors.input,
  },
  searchInput: { flex: 1, height: 40, color: colors.text, fontSize: 14.5, paddingVertical: 0 },
  chips: { gap: 6, paddingVertical: 1 },
  // Wraps so three pills keep readable labels on narrow phones.
  filterRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  // Matches the pill in ProjectFilter.tsx.
  filterPill: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 34,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  filterPillText: { flexShrink: 1, fontSize: 13.5, fontWeight: "500", color: colors.text },
  sheetTitle: { fontFamily: monoFamily, fontSize: 10.5, letterSpacing: 1, color: colors.textFaint },
  offline: { flexDirection: "row", alignItems: "center", gap: 6 },
  offlineText: { fontFamily: monoFamily, fontSize: 11, color: colors.warning },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: 6,
    backgroundColor: colors.bg,
  },
  groupTitle: { fontFamily: monoFamily, fontSize: 10.5, letterSpacing: 1, color: colors.textMuted },
  groupCount: { ...font.monoSm },
  row: {
    paddingVertical: 11,
    paddingHorizontal: space.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
    gap: 4,
  },
  rowHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, fontSize: colors.skin === "desk" ? 15.5 : 14, fontWeight: "500", color: colors.text },
  time: { ...font.monoSm },
  metaInline: { ...font.monoSm, color: colors.textMuted },
  indent: { paddingLeft: 20, gap: 4 },
  summary: { fontSize: colors.skin === "desk" ? 14.5 : 13, lineHeight: colors.skin === "desk" ? 21 : 18, color: colors.textMuted },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 3 },
  meta: { fontFamily: monoFamily, fontSize: 11, color: colors.textFaint, fontVariant: ["tabular-nums"] },
}));
