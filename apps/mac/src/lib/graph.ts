import { SHARED_PROJECT_KEY, type LinkKind, type NoteStatus, type NoteType } from "@cortex/core";

export interface GraphNoteInput {
  id: string;
  title: string;
  type: NoteType;
  project_key: string | null;
  status: NoteStatus;
  updated_at?: string;
  /** Repo a harvested note came from: a Shared note's home project. */
  origin_repo?: string | null;
}

export interface GraphLinkInput {
  from_id: string;
  to_id: string;
  kind: LinkKind;
  reason?: string | null;
  created_by?: string;
  confirmed?: boolean;
}

export interface ProjectRef {
  key: string;
  aliases: readonly string[];
}

/** Where a note belongs on the map. */
export interface NoteHome {
  /** Project key, SHARED_PROJECT_KEY for a Shared note without a known project, null = no project. */
  homeProject: string | null;
  isShared: boolean;
}

/** Sentinel for "notes without a project" in the project filter. */
export const NO_PROJECT = "__none__";

export interface GraphFilter {
  /** null = every project; NO_PROJECT = unassigned only. */
  project: string | null;
  /** Empty = every type. */
  types: readonly NoteType[];
  includeArchived: boolean;
  /** ISO time: only notes updated since then. */
  since?: string | null;
  /** Drop notes with no links (among the visible ones). */
  hideOrphans?: boolean;
}

export interface GraphNode extends GraphNoteInput, NoteHome {
  degree: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: LinkKind;
  /** Null when missing or boilerplate (see `isBoilerplateReason`). */
  reason: string | null;
  created_by?: string;
  confirmed?: boolean;
}

export interface GraphData {
  nodes: GraphNode[];
  links: GraphEdge[];
  /** Links whose endpoint is not among the loaded notes (deleted or not fetched). */
  dangling: number;
}

const TYPE_COLORS: Record<"dark" | "light", Record<NoteType, string>> = {
  dark: {
    idea: "#FBBF24",
    task: "#F87171",
    note: "#A0A7B4",
    research: "#C084FC",
    solution: "#4ADE80",
    pattern: "#2DD4BF",
    rule: "#FB923C",
    snippet: "#7CC4FF",
    decision: "#F472B6",
    template: "#818CF8",
    resource: "#A3E635",
    project: "#F2F4F7",
  },
  // Same hues, dark enough to read on white.
  light: {
    idea: "#CA8A04",
    task: "#DC2626",
    note: "#6B7280",
    research: "#9333EA",
    solution: "#16A34A",
    pattern: "#0D9488",
    rule: "#EA580C",
    snippet: "#0284C7",
    decision: "#DB2777",
    template: "#4F46E5",
    resource: "#65A30D",
    project: "#1F2937",
  },
};

export const typeColor = (type: NoteType, theme: "light" | "dark"): string => TYPE_COLORS[theme][type];

/** Reasons written by code, not by a person or a model; they say nothing the link kind doesn't. */
const BOILERPLATE_REASONS = new Set(["wikilink", "harvested from this project", "reusable artifact from completed task"]);

export function isBoilerplateReason(reason: string | null | undefined): boolean {
  const text = (reason ?? "").trim().toLowerCase().replace(/\.$/, "");
  return text === "" || BOILERPLATE_REASONS.has(text) || text.startsWith("backlog note");
}

/** The reason worth showing, or null. */
export const linkReason = (reason: string | null | undefined): string | null => (isBoilerplateReason(reason) ? null : (reason?.trim() ?? null));

/** The project a repo key means: its own key first, then any project's alias. Never `_shared`. */
export function projectByRef<P extends ProjectRef>(ref: string | null | undefined, projects: readonly P[]): P | undefined {
  if (!ref) return undefined;
  const real = projects.filter((p) => p.key !== SHARED_PROJECT_KEY);
  return real.find((p) => p.key === ref) ?? real.find((p) => p.aliases.includes(ref));
}

/**
 * A Shared note lives with the project it came from: `origin_repo` (key or alias), else `cardProject`, the
 * project of the card it is `derived_from`. Without a known project it stays in `_shared`.
 */
export function resolveHomeProject(
  note: Pick<GraphNoteInput, "project_key" | "origin_repo">,
  projects: readonly ProjectRef[],
  cardProject?: string | null,
): NoteHome {
  if (note.project_key === null) return { homeProject: null, isShared: false };
  if (note.project_key !== SHARED_PROJECT_KEY) return { homeProject: projectByRef(note.project_key, projects)?.key ?? note.project_key, isShared: false };
  const home = projectByRef(note.origin_repo, projects) ?? projectByRef(cardProject, projects);
  return { homeProject: home?.key ?? SHARED_PROJECT_KEY, isShared: true };
}

/** Homes of all notes. `sharedAtHome: false` keeps every Shared note in `_shared` instead. */
export function resolveHomes(
  notes: readonly GraphNoteInput[],
  links: readonly GraphLinkInput[],
  projects: readonly ProjectRef[],
  sharedAtHome = true,
): Map<string, NoteHome> {
  const cards = new Map(notes.filter((n) => n.type === "project").map((n) => [n.id, n.project_key]));
  const cardOf = new Map<string, string | null>();
  for (const link of links) {
    const project = link.kind === "derived_from" ? cards.get(link.to_id) : undefined;
    if (!project) continue;
    // Several cards: the smallest key wins, whatever order the links arrive in.
    const known = cardOf.get(link.from_id);
    if (!known || project < known) cardOf.set(link.from_id, project);
  }
  return new Map(
    notes.map((note) => {
      const home = resolveHomeProject(note, projects, cardOf.get(note.id));
      return [note.id, home.isShared && !sharedAtHome ? { ...home, homeProject: SHARED_PROJECT_KEY } : home];
    }),
  );
}

const ownHome = (note: GraphNoteInput): NoteHome => ({ homeProject: note.project_key, isShared: note.project_key === SHARED_PROJECT_KEY });

/** A project takes its Shared notes along; `_shared` means every Shared note, wherever its home is. */
export function inProject(home: NoteHome, project: string | null): boolean {
  if (project === null) return true;
  if (project === NO_PROJECT) return home.homeProject === null;
  return project === SHARED_PROJECT_KEY ? home.isShared : home.homeProject === project;
}

export function matchesGraphFilter(note: GraphNoteInput, filter: GraphFilter, home: NoteHome = ownHome(note)): boolean {
  if (!filter.includeArchived && note.status === "archived") return false;
  if (filter.types.length > 0 && !filter.types.includes(note.type)) return false;
  if (filter.since && (note.updated_at ?? "") < filter.since) return false;
  return inProject(home, filter.project);
}

/** Notes and links that pass the filter. `homes` comes from `resolveHomes`; without it every note is home in its own project. */
export function buildGraphData(
  notes: readonly GraphNoteInput[],
  links: readonly GraphLinkInput[],
  filter: GraphFilter,
  homes?: ReadonlyMap<string, NoteHome>,
): GraphData {
  const known = new Set(notes.map((n) => n.id));
  const visible = new Map<string, GraphNoteInput>();
  for (const note of notes) if (matchesGraphFilter(note, filter, homes?.get(note.id))) visible.set(note.id, note);

  const degree = new Map<string, number>();
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  let dangling = 0;
  for (const link of links) {
    if (!known.has(link.from_id) || !known.has(link.to_id)) {
      dangling += 1;
      continue;
    }
    if (link.from_id === link.to_id || !visible.has(link.from_id) || !visible.has(link.to_id)) continue;
    const key = `${link.from_id}>${link.to_id}:${link.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { from_id: source, to_id: target, reason, ...rest } = link;
    edges.push({ ...rest, source, target, reason: linkReason(reason) });
    degree.set(link.from_id, (degree.get(link.from_id) ?? 0) + 1);
    degree.set(link.to_id, (degree.get(link.to_id) ?? 0) + 1);
  }

  const kept = filter.hideOrphans ? [...visible.values()].filter((note) => degree.has(note.id)) : [...visible.values()];
  const nodes = kept.map((note): GraphNode => ({ ...note, ...(homes?.get(note.id) ?? ownHome(note)), degree: degree.get(note.id) ?? 0 }));
  return { nodes, links: edges, dangling };
}

/** Edge endpoint id: a string until react-force-graph swaps in the node object. */
export function endId(end: unknown): string | null {
  if (typeof end === "string") return end;
  return typeof end === "object" && end !== null && "id" in end ? String(end.id) : null;
}
