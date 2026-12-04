import { NoteTypeSchema, SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { AddProjectModal } from "../../src/components/ProjectPicker";
import { Badge, Chip, Empty } from "../../src/components/ui";
import { noteTypeLabel, projectLabel, promotionLabel } from "../../src/labels";
import { cacheFeedNotes, searchCachedNotes } from "../../src/lib/db";
import { fetchFeed, type FeedFilter, type FeedNote } from "../../src/lib/notes";
import { useApp, useClient } from "../../src/state/app";
import { useProjects } from "../../src/state/useProjects";
import { colors, font, radius, space, touch } from "../../src/theme";

export default function FeedScreen() {
  const client = useClient();
  const { online } = useApp();
  const router = useRouter();
  const { projects, add: addProject } = useProjects();
  const [query, setQuery] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [type, setType] = useState<NoteType | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);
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

  // Debounced so typing does not fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => void load({ query, project, type, includeArchived }), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, query, project, type, includeArchived]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load({ query, project, type, includeArchived });
    setRefreshing(false);
  }, [load, query, project, type, includeArchived]);

  const header = (
    <View style={styles.header}>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Поиск по заметкам"
        placeholderTextColor={colors.textFaint}
        selectionColor={colors.accent}
        style={styles.search}
        returnKeyType="search"
        accessibilityLabel="Поиск"
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        <Chip label="Все" selected={project === null} onPress={() => setProject(null)} />
        <Chip label="Общее" selected={project === SHARED_PROJECT_KEY} onPress={() => setProject(SHARED_PROJECT_KEY)} />
        {projects
          .filter((p) => p.key !== SHARED_PROJECT_KEY)
          .map((p) => (
            <Chip key={p.key} label={projectLabel(p.key)} selected={project === p.key} onPress={() => setProject(p.key)} />
          ))}
        <Chip label="+ Проект" color={colors.accent} onPress={() => setAdding(true)} />
      </ScrollView>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        <Chip label={includeArchived ? "✓ Архив" : "Архив"} selected={includeArchived} onPress={() => setIncludeArchived((v) => !v)} />
        <Chip label="Любой тип" selected={type === null} onPress={() => setType(null)} />
        {NoteTypeSchema.options.map((t) => (
          <Chip key={t} label={noteTypeLabel[t]} selected={type === t} onPress={() => setType(type === t ? null : t)} />
        ))}
      </ScrollView>
      {offline ? <Text style={font.small}>Офлайн: показан локальный кэш</Text> : null}
    </View>
  );

  return (
    <>
      <FlatList
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={styles.list}
        data={notes}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        ListEmptyComponent={<Empty title="Ничего не найдено" hint={query ? "Измените запрос или фильтры" : "Принятые заметки появятся здесь"} />}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => <NoteCard note={item} onPress={() => router.push({ pathname: "/note/[id]", params: { id: item.id } })} />}
      />
      <AddProjectModal visible={adding} onClose={() => setAdding(false)} onCreated={addProject} />
    </>
  );
}

function NoteCard({ note, onPress }: { note: FeedNote; onPress: () => void }) {
  const promotion = note.promotion ? promotionLabel[note.promotion.status] : null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.75 }, note.status === "archived" && { opacity: 0.6 }]}
    >
      <Text style={font.heading} numberOfLines={2}>
        {note.stale ? "⚠ " : ""}
        {note.title}
      </Text>
      {note.summary ? <Text style={[font.small, { fontSize: 14 }]} numberOfLines={2}>{note.summary}</Text> : null}
      <View style={styles.badges}>
        <Badge label={noteTypeLabel[note.type]} color={colors.accent} />
        <Badge label={projectLabel(note.project_key)} />
        {note.status === "archived" ? <Badge label="Архив" color={colors.textFaint} /> : null}
        {promotion ? (
          <Badge
            label={note.promotion?.card_status ? `${promotion.text} · ${note.promotion.card_status}` : promotion.text}
            color={promotion.color}
          />
        ) : null}
        <Text style={styles.meta}>~{note.token_estimate} tok</Text>
        {note.attachment_count > 0 ? <Text style={styles.meta}>📎 {note.attachment_count}</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, gap: space.md },
  header: { gap: space.sm, marginBottom: space.xs },
  search: {
    minHeight: touch,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    color: colors.text,
    fontSize: 16,
    paddingHorizontal: space.lg,
  },
  chips: { gap: space.sm, paddingVertical: 2 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: space.sm,
  },
  badges: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm },
  meta: { ...font.small, fontVariant: ["tabular-nums"] },
});
