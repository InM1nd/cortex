import { describe, expect, it } from "vitest";
import { NO_PROJECT, TYPE_COLORS, buildGraphData, type GraphFilter, type GraphLinkInput, type GraphNoteInput } from "./graph.ts";

const notes: GraphNoteInput[] = [
  { id: "a", title: "A", type: "solution", project_key: "p1", status: "active" },
  { id: "b", title: "B", type: "pattern", project_key: "p1", status: "active" },
  { id: "c", title: "C", type: "idea", project_key: "p2", status: "active" },
  { id: "d", title: "D", type: "solution", project_key: null, status: "archived" },
];
const links: GraphLinkInput[] = [
  { from_id: "a", to_id: "b", kind: "relates" },
  { from_id: "a", to_id: "b", kind: "relates" },
  { from_id: "a", to_id: "b", kind: "implements" },
  { from_id: "b", to_id: "c", kind: "derived_from" },
  { from_id: "c", to_id: "d", kind: "supersedes" },
  { from_id: "a", to_id: "gone", kind: "relates" },
];
const all: GraphFilter = { project: null, types: [], includeArchived: false };

describe("buildGraphData", () => {
  it("builds nodes sized by degree and colored by type, deduplicating edges", () => {
    const data = buildGraphData(notes, links, all);
    expect(data.nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(data.links.map((l) => `${l.source}>${l.target}:${l.kind}`)).toEqual(["a>b:relates", "a>b:implements", "b>c:derived_from"]);
    const b = data.nodes.find((n) => n.id === "b");
    expect(b).toMatchObject({ degree: 3, val: 4, color: TYPE_COLORS.pattern });
  });

  it("counts links to unknown notes as dangling and drops them", () => {
    expect(buildGraphData(notes, links, all).dangling).toBe(1);
  });

  it("drops edges to filtered-out notes without calling them dangling", () => {
    const data = buildGraphData(notes, links, { ...all, project: "p1" });
    expect(data.nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(data.links).toHaveLength(2);
    expect(data.dangling).toBe(1);
  });

  it("filters by type and archived status, and supports the no-project bucket", () => {
    expect(buildGraphData(notes, links, { ...all, types: ["solution"] }).nodes.map((n) => n.id)).toEqual(["a"]);
    expect(buildGraphData(notes, links, { ...all, includeArchived: true, types: ["solution"] }).nodes.map((n) => n.id)).toEqual(["a", "d"]);
    expect(buildGraphData(notes, links, { ...all, includeArchived: true, project: NO_PROJECT }).nodes.map((n) => n.id)).toEqual(["d"]);
  });

  it("returns fresh objects so the force layout can mutate them", () => {
    const first = buildGraphData(notes, links, all);
    const second = buildGraphData(notes, links, all);
    expect(first.nodes[0]).not.toBe(second.nodes[0]);
    expect(first.nodes[0]).not.toBe(notes[0]);
  });
});
