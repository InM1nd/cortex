import type { LinkKind } from "@cortex/core";
import { linkKindLabel } from "../labels.ts";
import type { MapMode, UiStyle } from "../state/uiStyle.ts";
import type { GraphNode } from "./graph.ts";
import { LANE, frameId, placeLabel, type Frame, type MapLayout, type Rect } from "./mapLayout.ts";

/** What the map shows right now. Painters only read it, so one frame is a pure function of a scene and the zoom. */
export type MapNode = { id: string; x: number; y: number; r: number } & ({ kind: "note"; note: GraphNode } | { kind: "project"; frame: Frame });
export interface MapEdge {
  source: string;
  target: string;
  kind: LinkKind | "bundle";
  reason: string | null;
  /** Links in a bundle; 1 for a plain link. */
  count: number;
  /** Between two projects. */
  cross: boolean;
  /** Shared note to its own project card. */
  home: boolean;
}
export interface Scene {
  mode: MapMode;
  style: UiStyle;
  theme: "light" | "dark";
  accent: string;
  layout: MapLayout;
  nodes: readonly MapNode[];
  edges: readonly MapEdge[];
  colorOf(node: MapNode): string;
  projectColor(key: string | null): string;
  projectName(key: string | null): string;
  /** Focus mode: the note in the middle. */
  center: string | null;
  hovered: string | null;
  selected: string | null;
  /** Bright ids (neighbours of the pointed note, or search hits); null = everything. */
  lit: ReadonlySet<string> | null;
  /** Ids that pass the filters; null = everything. */
  pass: ReadonlySet<string> | null;
  /** The pointed note and its neighbours: shown in full even when a filter leaves them out. */
  near: ReadonlySet<string> | null;
  matches: ReadonlySet<string> | null;
  /** Project filter, to quiet the other frames. */
  project: string | null;
  allLabels: boolean;
}

// Canvas can't resolve `ui-serif`/`ui-monospace` everywhere; name the faces with fallbacks.
const FONT = { desk: '-apple-system, "SF Pro Text", system-ui, sans-serif', console: '"SF Mono", ui-monospace, Menlo, monospace' };
export const INK = {
  dark: { link: "oklch(0.65 0 0 / 0.42)", linkDim: "oklch(0.5 0 0 / 0.08)", linkOn: "oklch(0.85 0 0 / 0.8)", stroke: "oklch(0.145 0 0)", hollow: "oklch(0.178 0 0)", pill: "oklch(0.145 0 0 / 0.88)", label: "oklch(0.8 0 0)", labelFocus: "oklch(0.97 0 0)", kind: "oklch(0.66 0 0)", badge: "oklch(0.97 0 0)" },
  light: { link: "oklch(0.45 0.01 286 / 0.36)", linkDim: "oklch(0.45 0.01 286 / 0.06)", linkOn: "oklch(0.25 0.01 286 / 0.7)", stroke: "oklch(0.21 0.006 286 / 0.3)", hollow: "oklch(1 0 0)", pill: "oklch(1 0 0 / 0.92)", label: "oklch(0.37 0.006 286)", labelFocus: "oklch(0.15 0.006 286)", kind: "oklch(0.5 0.01 286)", badge: "oklch(0.21 0.006 286)" },
} as const;
const REST_TITLE = 28;

export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
export const frameCount = ({ own, shared }: Pick<Frame, "own" | "shared">): string => (shared > 0 ? `${own} + ${shared} shared` : String(own));
export const isFilteredOut = (scene: Pick<Scene, "pass" | "near">, id: string): boolean => scene.pass !== null && !scene.pass.has(id) && !scene.near?.has(id);
export const isFaded = (scene: Pick<Scene, "pass" | "near" | "lit">, id: string): boolean => isFilteredOut(scene, id) || (scene.lit !== null && !scene.lit.has(id));
const frameQuiet = (scene: Scene, frame: Frame) => scene.project !== null && scene.project !== frameId(frame.key) && !scene.nodes.some((n) => n.kind === "note" && n.note.homeProject === frame.key && scene.pass?.has(n.id));

/** Project areas, under links and notes. */
export function paintFrames(ctx: CanvasRenderingContext2D, scale: number, scene: Scene): void {
  if (scene.mode !== "islands" && scene.mode !== "lanes") return;
  ctx.save();
  ctx.setLineDash([]);
  for (const frame of scene.layout.frames) {
    const quiet = frameQuiet(scene, frame) ? 0.3 : 1;
    ctx.beginPath();
    if (scene.mode === "islands") ctx.arc(frame.x, frame.y, frame.w / 2, 0, Math.PI * 2);
    else ctx.roundRect(frame.x - frame.w / 2, frame.y - frame.h / 2, frame.w, frame.h, scene.style === "desk" ? 12 : 5);
    const color = scene.projectColor(frame.key);
    if (scene.style === "desk") {
      ctx.globalAlpha = (scene.theme === "light" ? 0.11 : 0.09) * quiet;
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.globalAlpha = (scene.style === "desk" ? 0.35 : 0.5) * quiet;
    ctx.lineWidth = 1 / scale;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  ctx.restore();
}

export function paintNode(ctx: CanvasRenderingContext2D, scale: number, scene: Scene, node: MapNode): void {
  const ink = INK[scene.theme];
  const color = scene.colorOf(node);
  const circle = (r: number) => {
    ctx.beginPath();
    ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
  };
  ctx.save();
  ctx.setLineDash([]);
  ctx.globalAlpha = isFilteredOut(scene, node.id) ? 0.12 : isFaded(scene, node.id) ? 0.2 : 1;
  if (node.kind === "project") {
    circle(node.r);
    ctx.fillStyle = ink.hollow;
    ctx.fill();
    const alpha = ctx.globalAlpha;
    ctx.globalAlpha = alpha * 0.28;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.font = `600 ${Math.min(16, node.r * 0.7)}px ${FONT[scene.style]}`;
    ctx.fillStyle = ink.badge;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(node.frame.own), node.x, node.y);
  } else if (node.note.type === "project") {
    // Project card: a solid core inside a clear ring.
    circle(node.r - 1);
    ctx.fillStyle = ink.hollow;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
    circle(node.r * 0.55);
    ctx.fillStyle = color;
    ctx.fill();
  } else if (node.note.isShared) {
    circle(node.r - 0.9);
    ctx.fillStyle = ink.hollow;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = color;
    ctx.stroke();
  } else {
    circle(node.r);
    ctx.fillStyle = color;
    ctx.fill();
    // A ring keeps pale colors visible on either canvas.
    ctx.lineWidth = (scene.style === "console" ? 1.5 : 1) / scale;
    ctx.strokeStyle = ink.stroke;
    ctx.stroke();
  }
  if (node.id === scene.selected || node.id === scene.hovered) {
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2 / scale;
    ctx.strokeStyle = scene.accent;
    circle(node.r + 3.5 / scale);
    ctx.stroke();
  }
  ctx.restore();
}

/** Longest prefix of `text` that fits `width` in the current font. */
function fitText(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= width) low = mid;
    else high = mid - 1;
  }
  return low === 0 ? "" : `${text.slice(0, low).trimEnd()}…`;
}

/**
 * All names in one pass on top of everything, most important first. Every label reserves its rectangle,
 * and one that finds no free spot is left out, so labels never cover each other at any zoom.
 */
export function paintLabels(ctx: CanvasRenderingContext2D, scale: number, scene: Scene): void {
  const ink = INK[scene.theme];
  const font = FONT[scene.style];
  const taken: Rect[] = [];
  const px = (scene.style === "console" ? 10.5 : 12) / scale;
  const pad = 3 / scale;
  const active = scene.hovered ?? scene.selected ?? scene.center;
  const byKey = new Map(scene.nodes.map((n) => [n.id, n]));
  const done = new Set<string>();
  const nodeRects = scene.nodes.map((n): Rect => ({ x: n.x - n.r, y: n.y - n.r, w: n.r * 2, h: n.r * 2 }));

  const draw = (text: string, rect: Rect, color: string, pill = true) => {
    if (pill) {
      ctx.fillStyle = ink.pill;
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 3 / scale);
      ctx.fill();
    }
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, rect.x + pad, rect.y + rect.h / 2);
  };
  const setFont = (weight: number, size: number) => {
    ctx.font = `${weight} ${size}px ${font}`;
  };
  /** Beside the note: right, left, below or above, whichever is free. */
  const nameNode = (node: MapNode, { full = false, clear = false } = {}) => {
    if (done.has(node.id)) return;
    const title = node.kind === "project" ? `${scene.projectName(node.frame.key)} · ${frameCount(node.frame)}` : node.note.title;
    const text = full || node.kind === "project" ? title : clip(title, REST_TITLE);
    setFont(full || node.kind === "project" ? 600 : 400, px);
    const w = ctx.measureText(text).width + pad * 2;
    const h = px * 1.5;
    const gap = node.r + 4 / scale;
    const right = { x: node.x + gap, y: node.y - h / 2, w, h };
    const left = { x: node.x - gap - w, y: node.y - h / 2, w, h };
    const below = { x: node.x - w / 2, y: node.y + gap, w, h };
    const above = { x: node.x - w / 2, y: node.y - gap - h, w, h };
    const spots = node.kind === "project" || node.id === scene.center ? [below, above, right, left] : scene.mode === "focus" && node.x < -1 ? [left, below, above, right] : [right, left, below, above];
    const spot = placeLabel(spots, taken, clear ? nodeRects : []);
    if (!spot) return;
    done.add(node.id);
    draw(text, spot, full ? ink.labelFocus : ink.label);
  };

  /** Off other notes if possible, over them if not. */
  const nameAnyway = (node: MapNode) => {
    nameNode(node, { clear: true });
    nameNode(node);
  };

  ctx.save();
  ctx.setLineDash([]);

  // 1. What you point at, then what is selected: always the full title.
  for (const id of [scene.hovered, scene.selected, scene.center]) {
    const node = id === null ? undefined : byKey.get(id);
    if (node) nameNode(node, { full: true });
  }

  // 2. Project names.
  if (scene.mode === "islands") {
    const size = (scene.style === "console" ? 11.5 : 13) / scale;
    for (const frame of scene.layout.frames) {
      if (frameQuiet(scene, frame)) continue;
      setFont(600, size);
      const text = `${scene.projectName(frame.key)} · ${frame.own + frame.shared}`;
      const w = ctx.measureText(text).width + pad * 2;
      const h = size * 1.4;
      const x = frame.x - w / 2;
      const spot = placeLabel([{ x, y: frame.y - frame.h / 2 - h - 2 / scale, w, h }, { x, y: frame.y + frame.h / 2 + 2 / scale, w, h }], taken);
      if (spot) draw(text, spot, ink.labelFocus);
    }
  }
  if (scene.mode === "lanes") paintLaneText();

  const bright = scene.nodes.filter((n) => !isFaded(scene, n.id)).sort((a, b) => degreeOf(b) - degreeOf(a) || (a.id < b.id ? -1 : 1));

  if (scene.mode === "overview") {
    // Counts on the bundles of the project in question.
    setFont(600, px);
    for (const edge of scene.edges) {
      if (active === null || (edge.source !== active && edge.target !== active)) continue;
      const [a, b] = [byKey.get(edge.source), byKey.get(edge.target)];
      if (!a || !b) continue;
      const text = String(edge.count);
      const w = ctx.measureText(text).width + pad * 2;
      const h = px * 1.5;
      const spots = [0.5, 0.4, 0.6].map((t) => {
        const at = arcPoint(a, b, curvature(edge, scene.mode), t);
        return { x: at.x - w / 2, y: at.y - h / 2, w, h };
      });
      const spot = placeLabel(spots, taken);
      if (spot) draw(text, spot, ink.labelFocus);
    }
    for (const node of bright) nameNode(node);
  } else if (scene.mode === "focus") {
    const ring = new Set(scene.edges.flatMap((e) => (e.source === scene.center ? [e.target] : e.target === scene.center ? [e.source] : [])));
    for (const node of bright) if (ring.has(node.id)) nameAnyway(node);
    paintReasons();
    for (const node of bright) nameNode(node, { clear: true });
  } else if (scene.mode === "islands") {
    // 3. Project cards (unless the island already says the same name), neighbours of the pointed note, search hits.
    for (const node of bright) {
      if (node.kind !== "note" || node.note.type !== "project") continue;
      if (node.note.title === scene.projectName(node.note.homeProject)) done.add(node.id);
      else if (scale >= 1.1 || scene.lit !== null) nameNode(node, { clear: scene.lit === null });
    }
    if (active !== null && scene.lit) for (const node of bright) nameAnyway(node);
    if (scene.matches) for (const node of bright) if (scene.matches.has(node.id)) nameAnyway(node);
    // 4. The rest, best connected first, as the zoom makes room.
    for (const node of bright) if (scene.allLabels || scale >= 2 || (scale >= 1.2 && degreeOf(node) >= 5)) nameNode(node, { clear: true });
  }
  ctx.restore();

  /** Titles live in their cells and scale with the map, so a block always reads as a list. */
  function paintLaneText() {
    const cellFont = scene.style === "console" ? 9.5 : 10.5;
    if (cellFont * scale < 4.5) return;
    for (const frame of scene.layout.frames) {
      const alpha = frameQuiet(scene, frame) ? 0.3 : 1;
      const left = frame.x - frame.w / 2 + LANE.pad;
      const top = frame.y - frame.h / 2;
      setFont(600, 12);
      const count = frameCount(frame);
      const countWidth = ctx.measureText(count).width;
      const name = fitText(ctx, scene.projectName(frame.key), frame.w - LANE.pad * 2 - countWidth - 10);
      if (!placeLabel([{ x: left, y: top + 5, w: frame.w - LANE.pad * 2, h: 17 }], taken)) continue;
      ctx.globalAlpha = alpha;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillStyle = ink.labelFocus;
      ctx.fillText(name, left, top + 14);
      ctx.fillStyle = ink.kind;
      ctx.textAlign = "right";
      ctx.fillText(count, frame.x + frame.w / 2 - LANE.pad, top + 14);
    }
    for (const node of scene.nodes) {
      if (node.kind !== "note" || done.has(node.id)) continue;
      const x = node.x + 11;
      const w = LANE.cell - LANE.dot - 11 - 4;
      if (!placeLabel([{ x, y: node.y - 8, w, h: 16 }], taken)) continue;
      ctx.globalAlpha = isFilteredOut(scene, node.id) ? 0.18 : isFaded(scene, node.id) ? 0.35 : 1;
      setFont(node.note.type === "project" ? 600 : 400, cellFont);
      ctx.fillStyle = ink.label;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(fitText(ctx, node.note.title, w), x, node.y);
    }
    ctx.globalAlpha = 1;
  }

  /** Focus: link kind and the written reason on the center's own links. */
  function paintReasons() {
    const size = (scene.style === "console" ? 9.5 : 10.5) / scale;
    setFont(400, size);
    for (const edge of scene.edges) {
      if (edge.kind === "bundle" || (edge.source !== scene.center && edge.target !== scene.center)) continue;
      const [center, other] = edge.source === scene.center ? [byKey.get(edge.source), byKey.get(edge.target)] : [byKey.get(edge.target), byKey.get(edge.source)];
      if (!center || !other || isFaded(scene, other.id)) continue;
      const kind = linkKindLabel(edge.kind);
      // A long reason first, then a short one, then the bare kind: whatever fits.
      const texts = edge.reason ? [`${kind}: ${clip(edge.reason, 34)}`, `${kind}: ${clip(edge.reason, 18)}`, kind] : [kind];
      for (const text of texts) {
        const w = ctx.measureText(text).width + pad * 2;
        const h = size * 1.5;
        const spots = [0.6, 0.5, 0.7, 0.4].map((t) => ({ x: center.x + (other.x - center.x) * t - w / 2, y: center.y + (other.y - center.y) * t - h / 2, w, h }));
        const spot = placeLabel(spots, taken, nodeRects);
        if (!spot) continue;
        draw(text, spot, ink.kind);
        break;
      }
    }
  }
}

const degreeOf = (node: MapNode) => (node.kind === "note" ? node.note.degree : node.frame.own + node.frame.shared);

/** Links between projects bend, so they stand apart from the ones inside. */
export const curvature = (edge: Pick<MapEdge, "cross" | "kind">, mode: MapMode): number =>
  mode === "focus" ? 0 : edge.kind === "bundle" ? 0.12 : edge.cross ? 0.2 : mode === "lanes" ? 0.35 : 0;

/** Point on the same quadratic curve react-force-graph draws. */
function arcPoint(a: MapNode, b: MapNode, bend: number, t: number): { x: number; y: number } {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const [cx, cy] = [(a.x + b.x) / 2 + bend * dy, (a.y + b.y) / 2 - bend * dx];
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y };
}
