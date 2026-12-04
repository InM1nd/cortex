import type { LinkKind, NoteStatus, NoteType } from "@cortex/core";

export interface GraphNoteInput {
  id: string;
  title: string;
  type: NoteType;
  project_key: string | null;
  status: NoteStatus;
}

export interface GraphLinkInput {
  from_id: string;
  to_id: string;
  kind: LinkKind;
}

/** Sentinel for "notes without a project" in the project filter. */
export const NO_PROJECT = "__none__";

export interface GraphFilter {
  /** null = every project; NO_PROJECT = unassigned only. */
  project: string | null;
  /** Empty = every type. */
  types: readonly NoteType[];
  includeArchived: boolean;
}

export interface GraphNode extends GraphNoteInput {
  degree: number;
  /** Node area for react-force-graph (`nodeVal`). */
  val: number;
  color: string;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: LinkKind;
}

export interface GraphData {
  nodes: GraphNode[];
  links: GraphEdge[];
  /** Links whose endpoint is not among the loaded notes (deleted or not fetched). */
  dangling: number;
}

export const TYPE_COLORS: Record<NoteType, string> = {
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
};

export function matchesGraphFilter(note: GraphNoteInput, filter: GraphFilter): boolean {
  if (!filter.includeArchived && note.status === "archived") return false;
  if (filter.types.length > 0 && !filter.types.includes(note.type)) return false;
  if (filter.project === null) return true;
  if (filter.project === NO_PROJECT) return note.project_key === null;
  return note.project_key === filter.project;
}

/**
 * Fresh objects every call: react-force-graph mutates nodes (x/y) and replaces edge endpoints
 * with node objects, so inputs must never be shared with it.
 */
export function buildGraphData(
  notes: readonly GraphNoteInput[],
  links: readonly GraphLinkInput[],
  filter: GraphFilter,
): GraphData {
  const known = new Set(notes.map((n) => n.id));
  const visible = new Map<string, GraphNoteInput>();
  for (const note of notes) if (matchesGraphFilter(note, filter)) visible.set(note.id, note);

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
    edges.push({ source: link.from_id, target: link.to_id, kind: link.kind });
    degree.set(link.from_id, (degree.get(link.from_id) ?? 0) + 1);
    degree.set(link.to_id, (degree.get(link.to_id) ?? 0) + 1);
  }

  const nodes = [...visible.values()].map((note): GraphNode => {
    const d = degree.get(note.id) ?? 0;
    return { ...note, degree: d, val: 1 + d, color: TYPE_COLORS[note.type] };
  });
  return { nodes, links: edges, dangling };
}
