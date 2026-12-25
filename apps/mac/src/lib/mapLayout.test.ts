import { SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { describe, expect, it } from "vitest";
import { buildGraphData, resolveHomes, type GraphEdge, type GraphLinkInput, type GraphNode, type GraphNoteInput } from "./graph.ts";
import { LANE, busiestNote, isHomeLink, layoutFocus, layoutIslands, layoutLanes, placeLabel, projectBundles, projectRadius, rectsOverlap, type MapLayout, type Rect } from "./mapLayout.ts";
import { isFaded, paintLabels, type MapNode, type Scene } from "./mapPaint.ts";

/** The real base in numbers: ~230 notes, one project of 58, a cluster of 8 notes with 21 links. */
const PROJECTS: [key: string, own: number, shared: number][] = [
  ["ski", 58, 14],
  ["translator", 8, 3],
  ["cortex", 30, 9],
  ["tandem", 25, 12],
  ["tabula", 14, 4],
  ["jobber", 12, 5],
  ["site", 9, 0],
  ["bot", 4, 33],
  ["tiny", 1, 0],
];
const TYPES: NoteType[] = ["solution", "pattern", "rule", "decision", "task"];

function fixture(): { nodes: GraphNode[]; links: GraphEdge[] } {
  const notes: GraphNoteInput[] = [];
  const links: GraphLinkInput[] = [];
  const add = (id: string, type: NoteType, project_key: string | null, origin_repo: string | null = null) =>
    notes.push({ id, title: `Note ${id}`, type, project_key, status: "active", origin_repo });
  const link = (from_id: string, to_id: string, kind: GraphLinkInput["kind"] = "relates") => links.push({ from_id, to_id, kind });
  for (const [key, own, shared] of PROJECTS) {
    add(`${key}-000`, "project", key);
    for (let i = 1; i < own; i++) {
      add(`${key}-${String(i).padStart(3, "0")}`, TYPES[i % 5]!, key);
      if (key !== "translator" && i % 3 !== 0) link(`${key}-${String(i).padStart(3, "0")}`, `${key}-${String(Math.floor(i / 2)).padStart(3, "0")}`);
    }
    for (let i = 0; i < shared; i++) {
      add(`${key}-s${String(i).padStart(2, "0")}`, "pattern", SHARED_PROJECT_KEY, key);
      link(`${key}-s${String(i).padStart(2, "0")}`, `${key}-000`, "derived_from");
    }
  }
  for (let i = 0, made = 0; i < 8; i++) for (let j = i + 1; j < 8 && made < 21; j++, made++) link(`translator-00${i}`, `translator-00${j}`);
  for (let i = 0; i < 6; i++) add(`lost-${i}`, "pattern", SHARED_PROJECT_KEY, "marswalk");
  for (let i = 0; i < 5; i++) add(`free-${i}`, "idea", null);
  for (let i = 0; i < 9; i++) {
    link(`cortex-00${i + 1}`, `tandem-00${i}`);
    link(`tabula-00${i}`, `tandem-01${i}`, "implements");
    if (i < 4) link(`ski-01${i}`, `site-00${i}`);
  }
  const homes = resolveHomes(notes, links, PROJECTS.map(([key]) => ({ key, aliases: [] })));
  const data = buildGraphData(notes, links, { project: null, types: [], includeArchived: false }, homes);
  return { nodes: data.nodes, links: data.links };
}

/** Deterministic shuffle, so a failure can be repeated. */
function shuffled<T>(list: readonly T[]): T[] {
  return list.map((item, i) => ({ item, order: (i * 7919 + 13) % 1009 })).sort((a, b) => a.order - b.order).map(({ item }) => item);
}
const { nodes, links } = fixture();

function expectNoNodeOverlap(layout: MapLayout, gap: number) {
  const spots = [...layout.positions];
  const touching: string[] = [];
  spots.forEach(([a, p], i) => {
    for (const [b, q] of spots.slice(i + 1)) if (Math.hypot(p.x - q.x, p.y - q.y) < p.r + q.r + gap - 1e-6) touching.push(`${a} ${b}`);
  });
  expect(touching).toEqual([]);
}
const bySpot = (layout: MapLayout) => [...layout.positions].sort(([a], [b]) => (a < b ? -1 : 1));

describe("islands", () => {
  const layout = layoutIslands(nodes, links);

  it("places every note, whatever order the input comes in", () => {
    expect(layout.positions.size).toBe(nodes.length);
    const again = layoutIslands(shuffled(nodes), shuffled(links));
    expect(bySpot(again)).toEqual(bySpot(layout));
    expect(again.frames).toEqual(layout.frames);
  });

  it("keeps notes apart and inside their own island", () => {
    expectNoNodeOverlap(layout, 3);
    for (const node of nodes) {
      const spot = layout.positions.get(node.id)!;
      const island = layout.frames.find((f) => f.key === node.homeProject)!;
      expect(Math.hypot(spot.x - island.x, spot.y - island.y) + spot.r).toBeLessThan(island.w / 2);
    }
  });

  it("never overlaps islands and stays compact", () => {
    layout.frames.forEach((a, i) => {
      for (const b of layout.frames.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.w / 2 + b.w / 2);
    });
    const { x0, x1, y0, y1 } = layout.bounds;
    expect(x1 - x0).toBeLessThan(1150);
    expect(y1 - y0).toBeLessThan(800);
  });

  it("puts the card in the middle and Shared notes on an even rim", () => {
    const island = layout.frames.find((f) => f.key === "ski")!;
    expect(island).toMatchObject({ own: 58, shared: 14, hub: "ski-000" });
    expect(layout.positions.get("ski-000")).toMatchObject({ x: island.x, y: island.y });
    const distance = (id: string) => Math.hypot(layout.positions.get(id)!.x - island.x, layout.positions.get(id)!.y - island.y);
    const rim = nodes.filter((n) => n.homeProject === "ski" && n.isShared).map((n) => distance(n.id));
    expect(Math.max(...rim) - Math.min(...rim)).toBeLessThan(1e-6);
    expect(Math.min(...rim)).toBeGreaterThan(Math.max(...nodes.filter((n) => n.homeProject === "ski" && !n.isShared).map((n) => distance(n.id))));
  });

  it("has service islands only when they have notes", () => {
    expect(layout.frames.slice(-2).map((f) => f.key)).toEqual([SHARED_PROJECT_KEY, null]);
    expect(layoutIslands(nodes.filter((n) => n.homeProject === "ski"), links).frames.map((f) => f.key)).toEqual(["ski"]);
    expect(layoutIslands([], []).frames).toEqual([]);
  });
});

describe("overview", () => {
  it("bundles links between projects, once per pair", () => {
    const bundles = projectBundles(nodes, links);
    expect(bundles).toEqual([
      { a: "cortex", b: "tandem", count: 9 },
      { a: "site", b: "ski", count: 4 },
      { a: "tabula", b: "tandem", count: 9 },
    ]);
    expect(projectBundles(shuffled(nodes), shuffled(links))).toEqual(bundles);
  });

  it("sizes projects by their notes, inside their island", () => {
    const { frames } = layoutIslands(nodes, links);
    const radius = (key: string) => projectRadius(frames.find((f) => f.key === key)!);
    expect(radius("ski")).toBeGreaterThan(radius("cortex"));
    expect(radius("cortex")).toBeGreaterThan(radius("tiny"));
    for (const frame of frames) expect(projectRadius(frame)).toBeLessThanOrEqual(frame.w / 2);
  });
});

describe("lanes", () => {
  const layout = layoutLanes(nodes);

  it("is deterministic and places every note without overlap", () => {
    expect(layout.positions.size).toBe(nodes.length);
    expect(bySpot(layoutLanes(shuffled(nodes)))).toEqual(bySpot(layout));
    expectNoNodeOverlap(layout, 1);
  });

  it("keeps blocks apart, biggest first, notes inside", () => {
    const rects = layout.frames.map((f): Rect => ({ x: f.x - f.w / 2, y: f.y - f.h / 2, w: f.w, h: f.h }));
    rects.forEach((a, i) => {
      for (const b of rects.slice(i + 1)) expect(rectsOverlap(a, b)).toBe(false);
    });
    expect(layout.frames[0]!.key).toBe("ski");
    for (const node of nodes) {
      const spot = layout.positions.get(node.id)!;
      const rect = rects[layout.frames.findIndex((f) => f.key === node.homeProject)]!;
      expect(spot.x > rect.x && spot.x < rect.x + rect.w && spot.y > rect.y + LANE.head - 1 && spot.y < rect.y + rect.h).toBe(true);
    }
  });

  it("lists the card first and Shared notes last", () => {
    const y = (id: string) => layout.positions.get(id)!.y;
    const own = nodes.filter((n) => n.homeProject === "cortex" && !n.isShared && n.type !== "project").map((n) => y(n.id));
    const shared = nodes.filter((n) => n.homeProject === "cortex" && n.isShared).map((n) => y(n.id));
    expect(y("cortex-000")).toBeLessThan(Math.min(...own));
    expect(Math.min(...shared)).toBeGreaterThan(Math.max(...own));
  });
});

describe("focus", () => {
  it("puts neighbours on one ring and theirs on the next", () => {
    const near = layoutFocus(nodes, links, "cortex-001", 1);
    const far = layoutFocus(nodes, links, "cortex-001", 2);
    expect(near.positions.get("cortex-001")).toMatchObject({ x: 0, y: 0 });
    const neighbours = new Set(links.flatMap((l) => (l.source === "cortex-001" ? [l.target] : l.target === "cortex-001" ? [l.source] : [])));
    expect(new Set(near.positions.keys())).toEqual(new Set(["cortex-001", ...neighbours]));
    expect(far.positions.size).toBeGreaterThan(near.positions.size);
    const distance = (id: string) => Math.hypot(far.positions.get(id)!.x, far.positions.get(id)!.y);
    const inner = Math.max(...[...neighbours].map(distance));
    for (const id of far.positions.keys()) if (id !== "cortex-001" && !neighbours.has(id)) expect(distance(id)).toBeGreaterThan(inner + 50);
  });

  it("is deterministic and never overlaps, even around the busiest note", () => {
    for (const node of nodes) expectNoNodeOverlap(layoutFocus(nodes, links, node.id, 2), 2);
    const hub = busiestNote(nodes)!;
    expect(busiestNote(shuffled(nodes))).toBe(hub);
    expect(bySpot(layoutFocus(shuffled(nodes), shuffled(links), hub.id, 2))).toEqual(bySpot(layoutFocus(nodes, links, hub.id, 2)));
  });

  it("copes with a lonely or missing center", () => {
    expect(layoutFocus(nodes, links, "free-0", 2).positions.size).toBe(1);
    expect(layoutFocus(nodes, links, "gone", 1).positions.size).toBe(0);
    expect(busiestNote([])).toBeNull();
  });
});

describe("helpers", () => {
  it("knows the link the island already stands for", () => {
    const byKey = new Map(nodes.map((n) => [n.id, n]));
    expect(isHomeLink({ kind: "derived_from", source: "ski-s00", target: "ski-000" }, byKey)).toBe(true);
    expect(isHomeLink({ kind: "derived_from", source: "ski-s00", target: "cortex-000" }, byKey)).toBe(false);
    expect(isHomeLink({ kind: "relates", source: "ski-s00", target: "ski-000" }, byKey)).toBe(false);
  });

  it("never places a label over another", () => {
    const taken: Rect[] = [];
    const at = (x: number): Rect => ({ x, y: 0, w: 10, h: 5 });
    expect(placeLabel([at(0)], taken)).toEqual(at(0));
    expect(placeLabel([at(5), at(12)], taken)).toEqual(at(12));
    expect(placeLabel([at(5)], taken)).toBeNull();
    expect(placeLabel([at(30), at(60)], taken, [at(32)])).toEqual(at(60));
    expect(taken).toHaveLength(3);
  });
});

describe("labels", () => {
  /** Label backgrounds painted at this zoom; text is measured as a fixed width per character. */
  function pills(scale: number, change: Partial<Scene> = {}): Rect[] {
    const layout = layoutIslands(nodes, links);
    const painted: Rect[] = [];
    const ctx = {
      font: "",
      save() {}, restore() {}, setLineDash() {}, beginPath() {}, fill() {}, fillText() {},
      measureText: (text: string) => ({ width: (text.length * 7) / scale }),
      roundRect: (x: number, y: number, w: number, h: number) => void painted.push({ x, y, w, h }),
    };
    const scene: Scene = {
      mode: "islands", style: "desk", theme: "light", accent: "#000", layout, edges: [],
      nodes: nodes.map((note): MapNode => ({ kind: "note", id: note.id, ...layout.positions.get(note.id)!, note })),
      colorOf: () => "#000", projectColor: () => "#000", projectName: (key) => key ?? "none",
      center: null, hovered: null, selected: null, lit: null, pass: null, near: null, matches: null, project: null, allLabels: false, ...change,
    };
    paintLabels(ctx as unknown as CanvasRenderingContext2D, scale, scene);
    return painted;
  }

  it("name every island when the map is fitted into the smallest window", () => {
    const names: Record<string, string> = { ski: "Cozy Ski Resort", translator: "live-call-translator", tandem: "t3code-jcode", site: "portfolio-site", _shared: "Shared, no home" };
    const projectName = (key: string | null) => names[key ?? ""] ?? key ?? "No project";
    expect(pills(0.6, { projectName })).toHaveLength(layoutIslands(nodes, links).frames.length);
  });

  it("keep the pointed note's neighbours when a filter leaves them out", () => {
    const scene = { pass: new Set(["a"]), near: new Set(["a", "b"]), lit: new Set(["a", "b"]) };
    expect(["a", "b", "c"].map((id) => isFaded(scene, id))).toEqual([false, false, true]);
    expect(isFaded({ ...scene, near: null, lit: null }, "b")).toBe(true);
    const near = new Set(["cortex-001", "tandem-000"]);
    const pass = new Set(nodes.filter((n) => n.homeProject === "cortex").map((n) => n.id));
    const hover = { hovered: "cortex-001", lit: near, pass };
    expect(pills(1, { ...hover, near }).length).toBe(pills(1, hover).length + 1);
  });

  it("never overlap, at any zoom, and more appear closer up", () => {
    for (const scale of [0.4, 1, 1.5, 2.5, 5]) {
      const list = pills(scale, { allLabels: true, hovered: "ski-010", selected: "translator-003" });
      list.forEach((a, i) => {
        for (const b of list.slice(i + 1)) expect(rectsOverlap(a, b)).toBe(false);
      });
    }
    expect(pills(1)).toHaveLength(layoutIslands(nodes, links).frames.length);
    expect(pills(2.5).length).toBeGreaterThan(pills(1.3).length);
  });
});
