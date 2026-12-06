import { NoteTypeSchema, SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
import { OutboxBanner } from "../../src/components/OutboxBanner";
import { AddProjectModal } from "../../src/components/ProjectPicker";
import { Chip, Dot, Empty, Icon, IconButton } from "../../src/components/ui";
import { groupNotesByDay, noteTypeLabel, projectColor, projectLabel, promotionLabel, relativeTime } from "../../src/labels";
import { cacheFeedNotes, searchCachedNotes } from "../../src/lib/db";
import { fetchFeed, type FeedFilter, type FeedNote } from "../../src/lib/notes";
import { useApp, useClient } from "../../src/state/app";
import { useWorkspace } from "../../src/state/workspace";
import { colors, font, monoFamily, radius, space } from "../../src/theme";

type Density = "detailed" | "compact";

export default function FeedScreen() {
  const client = useClient();
  const { online } = useApp();
  const router = useRouter();
  const { projects, notesVersion } = useWorkspace();
  const [query, setQuery] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [type, setType] = useState<NoteType | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [density, setDensity] = useState<Density>("detailed");
  const [notes, setNotes] = useState<FeedNote[]>([]);
  const [offline, setOffline] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState(false);
  const requestId = useRef(0);

  const load = useCallback(
    async (filter: FeedFilter) => {
      const id = ++requestId.current;
      let rows: FeedNote[];
      let fromCache = false;
      try {
        if (!online) throw new Error("offline");
        rows = await fetchFeed(client, filter);
        void cacheFeedNotes(rows);
      } catch {
        rows = await searchCachedNotes(filter);
        fromCache = true;
      }
      if (id !== requestId.current) return; // a newer query already answered
      setNotes(rows);
      setOffline(fromCache);
    },
    [client, online],
  );

  // Debounced so typing does not fire a request per keystroke. Also re-runs when `online` flips (via `load`)
  // and on realtime/local note changes (`notesVersion`); old rows stay visible until new ones arrive.
  useEffect(() => {
    const timer = setTimeout(() => void load({ query, project, type, includeArchived }), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, notesVersion, query, project, type, includeArchived]);

  const filterRef = useRef<FeedFilter>({ query, project, type, includeArchived });
  filterRef.current = { query, project, type, includeArchived };
  useFocusEffect(
    useCallback(() => {
      void load(filterRef.current);
    }, [load]),
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load({ query, project, type, includeArchived });
    setRefreshing(false);
  }, [load, query, project, type, includeArchived]);

  // Search results keep their relevance order; browsing groups by day like the Mac Notes view.
  const searching = query.trim().length > 0;
  const sections = searching
    ? [{ title: "Results", data: notes }]
    : groupNotesByDay(notes).map((group) => ({ title: group.group, data: group.notes }));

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
        <IconButton
          icon={density === "detailed" ? "list" : "align-justify"}
          size={44}
          color={colors.textSoft}
          accessibilityLabel={density === "detailed" ? "Compact rows" : "Detailed rows"}
          onPress={() => setDensity((d) => (d === "detailed" ? "compact" : "detailed"))}
        />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        <Chip label="All" selected={project === null} onPress={() => setProject(null)} />
        <Chip
          label="Shared"
          dotColor={projectColor(SHARED_PROJECT_KEY)}
          selected={project === SHARED_PROJECT_KEY}
          onPress={() => setProject(SHARED_PROJECT_KEY)}
        />
        {projects
          .filter((p) => p.key !== SHARED_PROJECT_KEY)
          .map((p) => (
            <Chip key={p.key} label={projectLabel(p.key)} dotColor={projectColor(p.key)} selected={project === p.key} onPress={() => setProject(p.key)} />
          ))}
        <Chip label="Project" icon="plus" color={colors.textSoft} onPress={() => setAdding(true)} />
      </ScrollView>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        <Chip label="Archive" icon="archive" selected={includeArchived} onPress={() => setIncludeArchived((v) => !v)} />
        <Chip label="Any type" selected={type === null} onPress={() => setType(null)} />
        {NoteTypeSchema.options.map((t) => (
          <Chip key={t} label={noteTypeLabel[t]} selected={type === t} onPress={() => setType(type === t ? null : t)} />
        ))}
      </ScrollView>
      {offline ? (
        <View style={styles.offline}>
          <Icon name="cloud-off" size={12} color={colors.warning} />
          <Text style={styles.offlineText}>offline · showing local cache</Text>
        </View>
      ) : null}
    </View>
  );

  return (
    <>
      <SectionList
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ paddingBottom: space.xxl }}
        sections={sections}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        stickySectionHeadersEnabled
        renderSectionHeader={({ section }) => (
          <View style={styles.groupHeader}>
            <Text style={styles.groupTitle}>{section.title.toUpperCase()}</Text>
            <Text style={styles.groupCount}>{section.data.length}</Text>
          </View>
        )}
        ListEmptyComponent={
          <Empty icon="file-text" title="Nothing found" hint={query ? "Try a different search or filters" : "Kept notes show up here"} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <NoteRow note={item} density={density} onPress={() => router.push({ pathname: "/note/[id]", params: { id: item.id } })} />
        )}
      />
      <AddProjectModal visible={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function NoteRow({ note, density, onPress }: { note: FeedNote; density: Density; onPress: () => void }) {
  const promotion = note.promotion ? promotionLabel[note.promotion.status] : null;
  const archived = note.status === "archived";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={note.title}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.rowHover }, archived && { opacity: 0.55 }]}
    >
      <View style={styles.rowHead}>
        <Dot color={projectColor(note.project_key)} />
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
              {note.type} · {projectLabel(note.project_key)} · ~{note.token_estimate} tok
            </Text>
            {note.attachment_count > 0 ? (
              <View style={styles.metaItem}>
                <Icon name="paperclip" size={10} color={colors.textFaint} />
                <Text style={styles.meta}>{note.attachment_count}</Text>
              </View>
            ) : null}
            {promotion ? (
              <View style={styles.metaItem}>
                <Icon name="layers" size={10} color={promotion.color} />
                <Text style={[styles.meta, { color: promotion.color }]}>{note.promotion?.card_status ?? promotion.text}</Text>
              </View>
            ) : null}
            {archived ? <Text style={styles.meta}>archived</Text> : null}
          </View>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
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
    borderRadius: radius.sm,
    backgroundColor: colors.input,
  },
  searchInput: { flex: 1, height: 40, color: colors.text, fontSize: 14.5, paddingVertical: 0 },
  chips: { gap: 6, paddingVertical: 1 },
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
  title: { flex: 1, fontSize: 14, fontWeight: "500", color: colors.text },
  time: { ...font.monoSm },
  metaInline: { ...font.monoSm, color: colors.textMuted },
  indent: { paddingLeft: 15, gap: 4 },
  summary: { fontSize: 13, lineHeight: 18, color: colors.textMuted },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 3 },
  meta: { fontFamily: monoFamily, fontSize: 11, color: colors.textFaint, fontVariant: ["tabular-nums"] },
});
