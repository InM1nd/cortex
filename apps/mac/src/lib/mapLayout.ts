import { NoteTypeSchema, SHARED_PROJECT_KEY } from "@cortex/core";
import { NO_PROJECT, type GraphEdge, type GraphNode } from "./graph.ts";

/**
 * Map layouts: pure functions of notes and links, no randomness and no simulation left running.
 * Input order never matters (everything is sorted by id first), so a reload draws the same map.
 * Units are canvas units, about 1px when a ~230-note base is fitted into 1000×650.
 */
export interface Point {
  x: number;
  y: number;
}
export interface Placed extends Point {
  r: number;
}
export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** A project's area: a circle (Islands, w = h = diameter) or a block (Lanes). x/y is the center. */
export interface Frame extends Point {
  /** Project key, SHARED_PROJECT_KEY = Shared notes without a home, null = no project. */
  key: string | null;
  w: number;
  h: number;
  /** Notes of the project itself, and Shared notes that live with it. */
  own: number;
  shared: number;
  /** The project card at the center. */
  hub: string | null;
}
export interface MapLayout {
  positions: Map<string, Placed>;
  frames: Frame[];
  bounds: Bounds;
}
export interface Bundle {
  a: string | null;
  b: string | null;
  count: number;
}
type NameOf = (key: string | null) => string;

/** The window the whole map should fill at zoom 1. */
const VIEW = { w: 1000, h: 650 };
const EMPTY: Bounds = { x0: -100, y0: -60, x1: 100, y1: 60 };

export const frameId = (key: string | null): string => key ?? NO_PROJECT;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a: GraphNode, b: GraphNode) => compare(a.id, b.id);
const sortedEdges = (edges: readonly GraphEdge[]) =>
  [...edges].sort((a, b) => compare(a.source, b.source) || compare(a.target, b.target) || compare(a.kind, b.kind));

/** One radius for layout, painting, hit area and arrow tips. */
export function nodeRadius(node: Pick<GraphNode, "type" | "degree">): number {
  if (node.type === "project") return 9 + Math.min(4, Math.sqrt(node.degree) * 0.5);
  return 3.5 + Math.min(5, Math.sqrt(node.degree) * 1.1);
}

/** The project card; with several, the best linked one (the rest are laid out as ordinary notes). */
function hubOf(notes: readonly GraphNode[]): GraphNode | undefined {
  return notes.filter((n) => n.type === "project" && !n.isShared).sort((a, b) => b.degree - a.degree || byId(a, b))[0];
}

/** Notes by home project: biggest first, the two service groups last. */
function groupByHome(nodes: readonly GraphNode[]): { key: string | null; notes: GraphNode[] }[] {
  const groups = new Map<string | null, GraphNode[]>();
  for (const node of [...nodes].sort(byId)) {
    const list = groups.get(node.homeProject);
    if (list) list.push(node);
    else groups.set(node.homeProject, [node]);
  }
  const service = (key: string | null) => (key === null ? 2 : key === SHARED_PROJECT_KEY ? 1 : 0);
  return [...groups]
    .map(([key, notes]) => ({ key, notes }))
    .sort((a, b) => service(a.key) - service(b.key) || b.notes.length - a.notes.length || compare(frameId(a.key), frameId(b.key)));
}

// ---------------------------------------------------------------------------
// Islands
// ---------------------------------------------------------------------------

const SPACING = 21;
const NODE_GAP = 7;
const GRAVITY = 2.6;
const ISLAND_PAD = 10;
/** Shared notes per ring before a second ring opens. */
const RING_MAX = 30;

interface Body extends Placed {
  fixed: boolean;
}

/**
 * Fruchterman–Reingold with a fixed number of cooling steps, then collision passes until nothing touches.
 * ponytail: O(n²) per step; fine for islands of a few hundred notes, use a quadtree beyond that.
 */
function settle(bodies: Body[], springs: readonly (readonly [number, number])[]): void {
  const n = bodies.length;
  const steps = Math.max(30, Math.min(220, Math.round(60_000 / Math.max(n, 1))));
  const fx = new Float64Array(n);
  const fy = new Float64Array(n);
  for (let step = 0; step < steps; step++) {
    const heat = SPACING * (1 - step / steps);
    for (let i = 0; i < n; i++) {
      const a = bodies[i]!;
      fx[i] = fx[i]! - GRAVITY * a.x;
      fy[i] = fy[i]! - GRAVITY * a.y;
      for (let j = i + 1; j < n; j++) {
        const b = bodies[j]!;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const push = (SPACING * SPACING) / Math.max(dx * dx + dy * dy, 1);
        fx[i]! += dx * push;
        fy[i]! += dy * push;
        fx[j]! -= dx * push;
        fy[j]! -= dy * push;
      }
    }
    for (const [i, j] of springs) {
      const dx = bodies[j]!.x - bodies[i]!.x;
      const dy = bodies[j]!.y - bodies[i]!.y;
      const pull = Math.sqrt(dx * dx + dy * dy) / SPACING;
      fx[i]! += dx * pull;
      fy[i]! += dy * pull;
      fx[j]! -= dx * pull;
      fy[j]! -= dy * pull;
    }
    for (let i = 0; i < n; i++) {
      const body = bodies[i]!;
      const force = Math.sqrt(fx[i]! ** 2 + fy[i]! ** 2);
      if (!body.fixed && force > 0) {
        const move = Math.min(force, heat) / force;
        body.x += fx[i]! * move;
        body.y += fy[i]! * move;
      }
      fx[i] = 0;
      fy[i] = 0;
    }
  }
  for (let pass = 0, touching = true; touching && pass < 1000; pass++) {
    touching = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = bodies[i]!;
        const b = bodies[j]!;
        const min = a.r + b.r + NODE_GAP;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.sqrt(dx * dx + dy * dy);
        if (d >= min) continue;
        touching = true;
        if (d < 1e-6) [dx, dy, d] = [1, 0, 1];
        // Slightly past the limit, so passes converge instead of creeping up to it.
        const push = (min - Math.min(d, min) + 0.05) / d;
        const share = a.fixed ? 0 : b.fixed ? 1 : 0.5;
        a.x -= dx * push * share;
        a.y -= dy * push * share;
        b.x += dx * push * (1 - share);
        b.y += dy * push * (1 - share);
      }
    }
  }
}

/** One island around (0, 0): card in the middle, own notes around it, Shared notes on the rim. */
function islandBody(key: string | null, notes: readonly GraphNode[], edges: readonly GraphEdge[]): { spots: Map<string, Placed>; r: number; hub: string | null } {
  const spots = new Map<string, Placed>();
  const hub = hubOf(notes);
  const isRim = (n: GraphNode) => n.isShared && key !== SHARED_PROJECT_KEY;
  const inner = [...(hub ? [hub] : []), ...notes.filter((n) => n !== hub && !isRim(n))];
  const rim = notes.filter(isRim);

  // Sunflower seeding: even spread, no randomness.
  const bodies = inner.map((node, i): Body => {
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const distance = SPACING * 0.8 * Math.sqrt(i);
    return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance, r: nodeRadius(node), fixed: node === hub };
  });
  const at = new Map(inner.map((node, i) => [node.id, i]));
  const springs = edges.flatMap((e): [number, number][] => {
    const i = at.get(e.source);
    const j = at.get(e.target);
    return i === undefined || j === undefined ? [] : [[i, j]];
  });
  settle(bodies, springs);
  let edge = 0;
  bodies.forEach((body, i) => {
    spots.set(inner[i]!.id, { x: body.x, y: body.y, r: body.r });
    edge = Math.max(edge, Math.hypot(body.x, body.y) + body.r);
  });

  if (rim.length > 0) {
    const size = Math.max(...rim.map(nodeRadius));
    const spacing = size * 2 + 5;
    // Chord between neighbours on a full ring of `count` notes is at least `spacing`.
    const radiusFor = (count: number) => (count < 2 ? 0 : spacing / (2 * Math.sin(Math.PI / count)));
    let radius = Math.max(edge + size + NODE_GAP, radiusFor(Math.min(rim.length, RING_MAX)));
    const slots: Point[] = [];
    while (slots.length < rim.length) {
      const room = Math.max(1, Math.floor(Math.PI / Math.asin(Math.min(1, spacing / (2 * radius))) + 1e-9));
      const count = Math.min(room, rim.length - slots.length);
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        slots.push({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
      }
      edge = radius + size;
      radius += spacing;
    }
    // Linked notes pick the slot nearest to their links inside, so lines stay short; the rest fill up.
    const pullOf = (node: GraphNode): Point | null => {
      const ends = edges
        .filter((e) => !(e.kind === "derived_from" && e.target === hub?.id))
        .flatMap((e) => bodies[at.get(e.source === node.id ? e.target : e.target === node.id ? e.source : "") ?? -1] ?? []);
      return ends.length === 0 ? null : { x: ends.reduce((sum, p) => sum + p.x, 0) / ends.length, y: ends.reduce((sum, p) => sum + p.y, 0) / ends.length };
    };
    const pulled = rim.map((node) => ({ node, pull: pullOf(node) })).sort((a, b) => Number(b.pull !== null) - Number(a.pull !== null) || byId(a.node, b.node));
    for (const { node, pull } of pulled) {
      const distance = (slot: Point) => (pull ? Math.hypot(slot.x - pull.x, slot.y - pull.y) : 0);
      const slot = slots.reduce((best, next) => (distance(next) < distance(best) - 1e-9 ? next : best));
      slots.splice(slots.indexOf(slot), 1);
      spots.set(node.id, { ...slot, r: nodeRadius(node) });
    }
  }
  return { spots, r: edge + ISLAND_PAD, hub: hub?.id ?? null };
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/**
 * Circles side by side without overlap. The best connected goes first, then whichever is tied most to those
 * already placed; each takes the touching spot closest to its links and to the center of a VIEW-shaped map,
 * avoiding spots that put an island on top of a bundle between two others.
 */
function packCircles(radii: readonly number[], weight: (i: number, j: number) => number): Point[] {
  const n = radii.length;
  const total = radii.map((_, i) => radii.reduce((sum, _r, j) => sum + (i === j ? 0 : weight(i, j)), 0));
  const placed = new Map<number, Point>();
  const aspect = Math.sqrt(VIEW.w / VIEW.h);
  while (placed.size < n) {
    const tie = (i: number) => (placed.size === 0 ? total[i]! : [...placed.keys()].reduce((sum, j) => sum + weight(i, j), 0));
    let next = -1;
    for (let i = 0; i < n; i++) {
      if (placed.has(i)) continue;
      if (next < 0 || tie(i) > tie(next) || (tie(i) === tie(next) && radii[i]! > radii[next]!)) next = i;
    }
    if (placed.size === 0) {
      placed.set(next, { x: 0, y: 0 });
      continue;
    }
    const r = radii[next]!;
    const others = [...placed].map(([i, p]) => ({ i, ...p, r: radii[i]!, w: weight(next, i) }));
    const spots: Point[] = [];
    others.forEach((a, k) => {
      const da = a.r + r;
      for (let s = 0; s < 24; s++) spots.push({ x: a.x + Math.cos((s * Math.PI) / 12) * da, y: a.y + Math.sin((s * Math.PI) / 12) * da });
      for (const b of others.slice(k + 1)) {
        const db = b.r + r;
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        if (d > da + db || d === 0) continue;
        const along = (da * da - db * db + d * d) / (2 * d);
        const across = Math.sqrt(Math.max(0, da * da - along * along));
        const [ux, uy] = [(b.x - a.x) / d, (b.y - a.y) / d];
        for (const side of [1, -1]) spots.push({ x: a.x + ux * along - uy * across * side, y: a.y + uy * along + ux * across * side });
      }
    });
    let best: Point | null = null;
    let bestCost = Infinity;
    for (const spot of spots) {
      if (others.some((o) => Math.hypot(o.x - spot.x, o.y - spot.y) < o.r + r - 1e-6)) continue;
      let cost = Math.hypot(spot.x / aspect, spot.y * aspect);
      others.forEach((o, k) => {
        if (o.w > 0) {
          cost += 0.5 * Math.log1p(o.w) * Math.hypot(o.x - spot.x, o.y - spot.y);
          for (const other of others) if (other !== o && distanceToSegment(other, spot, o) < other.r) cost += 60;
        }
        for (const other of others.slice(k + 1)) if (weight(o.i, other.i) > 0 && distanceToSegment(spot, o, other) < r) cost += 60;
      });
      if (cost < bestCost - 1e-9) {
        best = spot;
        bestCost = cost;
      }
    }
    // A spot to the right of everything always exists; `best` covers it through the 24 angles.
    placed.set(next, best ?? { x: Math.max(...others.map((o) => o.x + o.r)) + r, y: 0 });
  }
  return radii.map((_, i) => placed.get(i)!);
}

/** Links between projects, one entry per pair; `a` sorts before `b`. */
export function projectBundles(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Bundle[] {
  const home = new Map(nodes.map((n) => [n.id, n.homeProject]));
  const bundles = new Map<string, Bundle>();
  for (const edge of edges) {
    const from = home.get(edge.source);
    const to = home.get(edge.target);
    if (from === undefined || to === undefined || from === to) continue;
    const [a, b] = compare(frameId(from), frameId(to)) < 0 ? [from, to] : [to, from];
    const id = JSON.stringify([a, b]);
    const bundle = bundles.get(id) ?? { a, b, count: 0 };
    bundle.count += 1;
    bundles.set(id, bundle);
  }
  return [...bundles].sort(([x], [y]) => compare(x, y)).map(([, bundle]) => bundle);
}

export function layoutIslands(nodes: readonly GraphNode[], links: readonly GraphEdge[], nameOf: NameOf = frameId): MapLayout {
  const edges = sortedEdges(links);
  const groups = groupByHome(nodes);
  const islands = groups.map(({ key, notes }) => ({ key, notes, ...islandBody(key, notes, edges) }));
  // Small islands get room for their title; the extra is capped so a long name can't blow the map up.
  const radii = islands.map(({ key, notes, r }) => Math.max(r + 9, Math.min(r + 45, (nameOf(key).length + ` · ${notes.length}`.length) * 3.4)));
  const index = new Map(islands.map((island, i) => [frameId(island.key), i]));
  const weights = new Map<string, number>();
  for (const { a, b, count } of projectBundles(nodes, edges)) {
    const [i, j] = [index.get(frameId(a))!, index.get(frameId(b))!];
    weights.set(`${Math.min(i, j)}:${Math.max(i, j)}`, count);
  }
  const centers = packCircles(radii, (i, j) => weights.get(`${Math.min(i, j)}:${Math.max(i, j)}`) ?? 0);

  const positions = new Map<string, Placed>();
  const frames = islands.map(({ key, notes, spots, r, hub }, i): Frame => {
    const center = centers[i]!;
    for (const [id, spot] of spots) positions.set(id, { x: center.x + spot.x, y: center.y + spot.y, r: spot.r });
    const shared = key === SHARED_PROJECT_KEY ? 0 : notes.filter((n) => n.isShared).length;
    return { key, ...center, w: r * 2, h: r * 2, own: notes.length - shared, shared, hub };
  });
  return { positions, frames, bounds: boundsOf(frames, 20) };
}

/** Radius of a project in Overview: grows with its notes, never past its island. */
export const projectRadius = (frame: Frame): number => Math.min(frame.w / 2, 10 + Math.sqrt(frame.own + frame.shared) * 3.6);

// ---------------------------------------------------------------------------
// Lanes
// ---------------------------------------------------------------------------

export const LANE = { cell: 156, row: 18, head: 26, pad: 9, gap: 14, dot: 8 } as const;

/** Project blocks on a grid, biggest first; in each: card, own notes by type, then Shared notes. */
export function layoutLanes(nodes: readonly GraphNode[]): MapLayout {
  const typeOrder = new Map(NoteTypeSchema.options.map((type, i) => [type, i]));
  const blocks = groupByHome(nodes).map(({ key, notes }) => {
    const hub = hubOf(notes);
    const byType = (a: GraphNode, b: GraphNode) => typeOrder.get(a.type)! - typeOrder.get(b.type)! || compare(a.title, b.title) || byId(a, b);
    const inSharedBlock = key === SHARED_PROJECT_KEY;
    const own = notes.filter((n) => n !== hub && (inSharedBlock || !n.isShared)).sort(byType);
    const shared = notes.filter((n) => n !== hub && !inSharedBlock && n.isShared).sort(byType);
    return { key, hub, own, shared, columns: Math.max(1, Math.round(Math.sqrt((notes.length * LANE.row * 1.4) / LANE.cell))) };
  });
  const pitch = LANE.cell + LANE.pad * 2 + LANE.gap;

  const arrange = (gridColumns: number): MapLayout => {
    const skyline = Array.from({ length: gridColumns }, () => 0);
    const positions = new Map<string, Placed>();
    const frames = blocks.map(({ key, hub, own, shared, columns }): Frame => {
      const span = Math.min(columns, gridColumns);
      const w = span * pitch - LANE.gap;
      const cell = (w - LANE.pad * 2) / span;
      const rows = (hub ? 1 : 0) + Math.ceil(own.length / span) + Math.ceil(shared.length / span);
      const h = LANE.head + rows * LANE.row + LANE.pad;
      // Lowest free spot wide enough, leftmost on ties.
      let column = 0;
      let top = Infinity;
      for (let c = 0; c + span <= gridColumns; c++) {
        const y = Math.max(...skyline.slice(c, c + span));
        if (y < top) [column, top] = [c, y];
      }
      skyline.fill(top + h + LANE.gap, column, column + span);
      const left = column * pitch;
      let row = 0;
      const put = (list: readonly GraphNode[]) => {
        list.forEach((node, i) => {
          positions.set(node.id, {
            x: left + LANE.pad + (i % span) * cell + LANE.dot,
            y: top + LANE.head + (row + Math.floor(i / span) + 0.5) * LANE.row,
            r: node === hub ? 7.5 : Math.min(6, nodeRadius(node)),
          });
        });
        row += Math.ceil(list.length / span);
      };
      if (hub) put([hub]);
      put(own);
      put(shared);
      return { key, x: left + w / 2, y: top + h / 2, w, h, own: own.length + (hub ? 1 : 0), shared: shared.length, hub: hub?.id ?? null };
    });
    return { positions, frames, bounds: boundsOf(frames, 0) };
  };

  const zoom = ({ x0, y0, x1, y1 }: Bounds) => Math.min(VIEW.w / (x1 - x0), VIEW.h / (y1 - y0));
  // The grid width that shows the whole base largest.
  return Array.from({ length: 9 }, (_, i) => arrange(i + 2)).reduce((best, next) => (zoom(next.bounds) > zoom(best.bounds) + 1e-9 ? next : best));
}

// ---------------------------------------------------------------------------
// Focus
// ---------------------------------------------------------------------------

/** The center note, its neighbours on a ring, and (depth 2) theirs on an outer one, fanned out behind them. */
export function layoutFocus(nodes: readonly GraphNode[], links: readonly GraphEdge[], center: string, depth: 1 | 2): MapLayout {
  const byKey = new Map(nodes.map((n) => [n.id, n]));
  const middle = byKey.get(center);
  if (!middle) return { positions: new Map(), frames: [], bounds: EMPTY };
  const near = new Map<string, Set<string>>();
  for (const { source, target } of links) {
    for (const [from, to] of [[source, target], [target, source]] as const) {
      if (!byKey.has(to)) continue;
      const set = near.get(from);
      if (set) set.add(to);
      else near.set(from, new Set([to]));
    }
  }
  // Same project side by side on the ring.
  const order = (ids: Iterable<string>) =>
    [...ids].map((id) => byKey.get(id)!).sort((a, b) => compare(frameId(a.homeProject), frameId(b.homeProject)) || byId(a, b));
  const seen = new Set([center]);
  const first = order(near.get(center) ?? []).filter((n) => n.id !== center);
  for (const n of first) seen.add(n.id);
  const children = first.map((parent) => {
    if (depth === 1) return [];
    const list = order([...(near.get(parent.id) ?? [])].filter((id) => !seen.has(id)));
    for (const n of list) seen.add(n.id);
    return list;
  });

  const shares = children.map((list) => 1 + list.length * 0.7);
  const sum = shares.reduce((a, b) => a + b, 0);
  const sectors = shares.map((share) => (share / sum) * 2 * Math.PI);
  const radiusFor = (spacing: number, angle: number) => spacing / (2 * Math.sin(Math.min(angle, Math.PI) / 2));
  const inner = Math.max(150, ...(sectors.length > 1 ? sectors.map((s) => radiusFor(30, s)) : []));
  const outer = Math.max(inner + 120, ...sectors.flatMap((s, i) => (children[i]!.length > 1 ? [radiusFor(24, s / children[i]!.length)] : [])));

  const positions = new Map<string, Placed>([[center, { x: 0, y: 0, r: nodeRadius(middle) + 3 }]]);
  const put = (node: GraphNode, angle: number, radius: number) => positions.set(node.id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, r: nodeRadius(node) });
  // Start to the right, where the first label has the most room.
  let from = sectors.length > 0 ? -sectors[0]! / 2 : 0;
  first.forEach((node, i) => {
    const sector = sectors[i]!;
    put(node, from + sector / 2, inner);
    children[i]!.forEach((child, k) => put(child, from + (sector * (k + 0.5)) / children[i]!.length, outer));
    from += sector;
  });
  const reach = children.some((list) => list.length > 0) ? outer : first.length > 0 ? inner : 60;
  // Room for labels at the sides.
  return { positions, frames: [], bounds: { x0: -reach - 110, x1: reach + 110, y0: -reach - 24, y1: reach + 24 } };
}

/** Best connected note, the default center of Focus. */
export function busiestNote(nodes: readonly GraphNode[]): GraphNode | null {
  return nodes.reduce<GraphNode | null>((best, n) => (!best || n.degree > best.degree || (n.degree === best.degree && n.id < best.id) ? n : best), null);
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** `top` leaves room for titles above the frames. */
export function boundsOf(frames: readonly Frame[], top: number): Bounds {
  if (frames.length === 0) return EMPTY;
  return {
    x0: Math.min(...frames.map((f) => f.x - f.w / 2)),
    x1: Math.max(...frames.map((f) => f.x + f.w / 2)),
    y0: Math.min(...frames.map((f) => f.y - f.h / 2)) - top,
    y1: Math.max(...frames.map((f) => f.y + f.h / 2)),
  };
}

/** A Shared note's link to the card of the project it lives with: the island already says that. */
export function isHomeLink(edge: Pick<GraphEdge, "kind" | "source" | "target">, byKey: ReadonlyMap<string, GraphNode>): boolean {
  const from = byKey.get(edge.source);
  const to = byKey.get(edge.target);
  return edge.kind === "derived_from" && from?.isShared === true && to?.type === "project" && from.homeProject === to.homeProject;
}

/** Top-left corner plus size. */
export interface Rect extends Point {
  w: number;
  h: number;
}
export const rectsOverlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Takes the first spot that is free of `taken` (and reserves it there) and of `avoid`; null = no room for this label. */
export function placeLabel(spots: readonly Rect[], taken: Rect[], avoid: readonly Rect[] = []): Rect | null {
  const spot = spots.find((s) => !taken.some((t) => rectsOverlap(s, t)) && !avoid.some((t) => rectsOverlap(s, t)));
  if (spot) taken.push(spot);
  return spot ?? null;
}
