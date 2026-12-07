import { SHARED_PROJECT_KEY } from "@cortex/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { CaptureFab, FAB_CLEARANCE } from "../../src/components/CaptureFab";
import { OutboxBanner } from "../../src/components/OutboxBanner";
import { ProjectEditor } from "../../src/components/ProjectEditor";
import { ProjectTile } from "../../src/components/ProjectGlyph";
import { AddProjectModal } from "../../src/components/ProjectPicker";
import { Button, Dot, Empty, Icon, IconButton } from "../../src/components/ui";
import { plural, projectLabel } from "../../src/labels";
import { searchCachedNotes } from "../../src/lib/db";
import {
  aggregateProjectStats,
  fetchProjectStats,
  NO_PROJECT_FILTER,
  type ProjectRow,
  type ProjectStats,
} from "../../src/lib/notes";
import { useApp, useClient } from "../../src/state/app";
import { makeStyles, useTheme } from "../../src/state/uiStyle";
import { useWorkspace } from "../../src/state/workspace";
import { monoFamily, space } from "../../src/theme";

type Stats = Map<string | null, ProjectStats>;

const EMPTY: ProjectStats = { noteCount: 0, boardCount: 0, staleCount: 0 };

/** Projects hub: one row per project with live note / board / stale counts; a tap opens Notes filtered to it. */
export default function ProjectsScreen() {
  const client = useClient();
  const { online } = useApp();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useStyles();
  const { projects, notesVersion, reloadProjects } = useWorkspace();
  const [stats, setStats] = useState<Stats>(new Map());
  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ProjectRow | null>(null);
  const requestId = useRef(0);

  const loadStats = useCallback(async () => {
    const id = ++requestId.current;
    let next: Stats;
    try {
      if (!online) throw new Error("offline");
      next = await fetchProjectStats(client);
    } catch {
      // shortcut: the cache holds at most the last ~100 synced cards, so offline counts can undercount.
      next = aggregateProjectStats(await searchCachedNotes({ query: "", project: null, type: null, includeArchived: false }));
    }
    if (id === requestId.current) setStats(next);
  }, [client, online]);

  useEffect(() => {
    void loadStats();
  }, [loadStats, notesVersion]);
  useFocusEffect(
    useCallback(() => {
      void loadStats();
    }, [loadStats]),
  );

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([reloadProjects(), loadStats()]);
    setRefreshing(false);
  };

  const title = (p: ProjectRow) => p.title || projectLabel(p.key);
  // Mac sidebar order: named projects A–Z, Shared last.
  const ordered = [
    ...projects.filter((p) => p.key !== SHARED_PROJECT_KEY).sort((a, b) => title(a).localeCompare(title(b))),
    ...projects.filter((p) => p.key === SHARED_PROJECT_KEY),
  ];
  const unassigned = stats.get(null);
  const openNotes = (key: string) => router.navigate({ pathname: "/feed", params: { project: key } });

  return (
    <>
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ paddingBottom: FAB_CLEARANCE }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
      >
        <View style={styles.header}>
          <OutboxBanner />
          <View style={styles.summary}>
            <Text style={styles.count}>{plural(ordered.length, "project")}</Text>
            <Button label="New project" icon="plus" size="sm" onPress={() => setAdding(true)} />
          </View>
        </View>
        {ordered.length === 0 ? <Empty icon="folder" title="No projects yet" hint="Add one to group notes by repo" /> : null}
        <View style={styles.list}>
          {ordered.map((p) => (
            <ProjectItem
              key={p.key}
              projectKey={p.key}
              title={title(p)}
              subtitle={p.key === SHARED_PROJECT_KEY ? null : p.key}
              stats={stats.get(p.key) ?? EMPTY}
              onPress={() => openNotes(p.key)}
              onEdit={() => setEditing(p)}
            />
          ))}
          {unassigned && unassigned.noteCount > 0 ? (
            <ProjectItem
              projectKey={null}
              title="No project"
              subtitle={null}
              stats={unassigned}
              onPress={() => openNotes(NO_PROJECT_FILTER)}
            />
          ) : null}
        </View>
      </ScrollView>
      <CaptureFab />
      <AddProjectModal visible={adding} onClose={() => setAdding(false)} />
      <ProjectEditor project={editing} onClose={() => setEditing(null)} />
    </>
  );
}

function ProjectItem({
  projectKey,
  title,
  subtitle,
  stats,
  onPress,
  onEdit,
}: {
  projectKey: string | null;
  title: string;
  subtitle: string | null;
  stats: ProjectStats;
  onPress: () => void;
  onEdit?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${plural(stats.noteCount, "note")}${stats.boardCount ? `, ${stats.boardCount} on board` : ""}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.rowHover }]}
    >
      <ProjectTile projectKey={projectKey} size={36} />
      <View style={styles.body}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.key} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
        <View style={styles.stats}>
          <Text style={styles.stat}>{plural(stats.noteCount, "note")}</Text>
          {stats.boardCount > 0 ? (
            <View style={styles.statItem}>
              <Dot color={colors.success} size={6} />
              <Text style={[styles.stat, { color: colors.success }]}>{stats.boardCount} on board</Text>
            </View>
          ) : null}
          {stats.staleCount > 0 ? (
            <View style={styles.statItem}>
              <Icon name="alert-triangle" size={10} color={colors.warning} />
              <Text style={[styles.stat, { color: colors.warning }]}>{stats.staleCount} stale</Text>
            </View>
          ) : null}
        </View>
      </View>
      {/* Nested Pressable takes the touch, so editing never also navigates. */}
      {onEdit ? <IconButton icon="edit-2" accessibilityLabel={`Edit ${title}`} onPress={onEdit} /> : null}
      <Icon name="chevron-right" size={15} color={colors.textFaint} />
    </Pressable>
  );
}

const useStyles = makeStyles((colors, font) => ({
  header: { gap: 10, padding: space.lg, paddingBottom: space.sm },
  summary: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  count: { ...font.mono, color: colors.textMuted },
  list: { borderTopWidth: 1, borderTopColor: colors.hairline },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: 12,
    paddingHorizontal: space.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
    backgroundColor: colors.bg,
  },
  body: { flex: 1, gap: 2 },
  title: { fontSize: 15, fontWeight: "600", color: colors.text },
  key: { ...font.monoSm },
  stats: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 2 },
  statItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  stat: { fontFamily: monoFamily, fontSize: 11, color: colors.textMuted, fontVariant: ["tabular-nums"] },
}));
