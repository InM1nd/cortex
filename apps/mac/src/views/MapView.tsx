import { NoteTypeSchema, SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from "react-force-graph-2d";
import { Icon } from "../components/icons.tsx";
import { Button } from "../components/ui.tsx";
import { linkKindLabel, noteTypeLabel, plural, projectColor } from "../labels.ts";
import { NO_PROJECT, TYPE_COLORS, buildGraphData, endId, neighbourhood, type GraphEdge, type GraphFilter, type GraphNode } from "../lib/graph.ts";
import { navigate, noteHref } from "../state/route.ts";
import { useProjectStyles } from "../lib/projectStyle.ts";
import { mapFilters, useAccent, useResolvedTheme, useUiStyle } from "../state/uiStyle.ts";
import { useWorkspace } from "../state/workspace.tsx";

type Node = NodeObject<GraphNode>;
type Edge = LinkObject<GraphNode, GraphEdge>;
type ColorBy = "project" | "type";
type Recency = "any" | "7" | "30";
const DAY_MS = 86_400_000;

/** Idle time after the last pointer/wheel input before the render loop is paused again. */
const IDLE_PAUSE_MS = 1200;
// Canvas can't resolve `ui-serif`/`ui-monospace` everywhere; name the faces with fallbacks.
const FONT = { desk: '-apple-system, "SF Pro Text", system-ui, sans-serif', console: '"SF Mono", ui-monospace, Menlo, monospace' };

/** After the first tick the library swaps edge endpoints (ids) for node objects with x/y. */
function position(end: unknown): { x: number; y: number } | null {
  if (typeof end !== "object" || end === null || !("x" in end) || !("y" in end)) return null;
  const { x, y } = end;
  return typeof x === "number" && typeof y === "number" ? { x, y } : null;
}
/** Canvas colors per theme; the focus ring takes the accent. */
const INK = {
  dark: { link: "oklch(0.55 0 0 / 0.28)", linkDim: "oklch(0.5 0 0 / 0.1)", linkOn: "oklch(0.85 0 0 / 0.8)", stroke: "oklch(0.145 0 0)", focus: "oklch(0.634 0.252 30.3)", pill: "oklch(0.145 0 0 / 0.85)", label: "oklch(0.8 0 0)", labelFocus: "oklch(0.97 0 0)", kind: "oklch(0.6 0 0)" },
  light: { link: "oklch(0.45 0.01 286 / 0.22)", linkDim: "oklch(0.45 0.01 286 / 0.07)", linkOn: "oklch(0.25 0.01 286 / 0.7)", stroke: "oklch(0.21 0.006 286 / 0.3)", focus: "oklch(0.21 0.006 286)", pill: "oklch(1 0 0 / 0.9)", label: "oklch(0.37 0.006 286)", labelFocus: "oklch(0.15 0.006 286)", kind: "oklch(0.54 0.01 286)" },
} as const;

export function MapView() {
  const style = useUiStyle();
  const theme = useResolvedTheme();
  const accent = useAccent(); // Re-read --accent when it changes.
  const projectStyles = useProjectStyles();
  const filtersMode = mapFilters.use();
  const { index, links, projects, projectName } = useWorkspace();
  const [filter, setFilter] = useState<GraphFilter>({ project: null, types: [], includeArchived: false, hideOrphans: false });
  const [recency, setRecency] = useState<Recency>("any");
  const [colorBy, setColorBy] = useState<ColorBy>("project");
  const [allLabels, setAllLabels] = useState(false);
  const [query, setQuery] = useState("");
  // 0 = whole map; 1 or 2 = only notes that many links away from the selected one.
  const [depth, setDepth] = useState<0 | 1 | 2>(0);
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const host = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraphMethods<Node, Edge> | undefined>(undefined);
  const engineRunning = useRef(false);
  // After picking a project (or type), frame its notes once the layout settles.
  const fitNext = useRef(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const since = useMemo(() => (recency === "any" ? null : new Date(Date.now() - Number(recency) * DAY_MS).toISOString()), [recency]);
  const data = useMemo(() => buildGraphData(index, links, { ...filter, since }), [index, links, filter, since]);
  const colorOf = useCallback((n: GraphNode) => (colorBy === "project" ? projectColor(n.project_key) : TYPE_COLORS[n.type]), [colorBy]);
  const summaries = useMemo(() => new Map(index.map((n) => [n.id, n.summary])), [index]);

  // Hover beats selection; everything not adjacent to the focus fades back.
  const focus = hovered ?? selected?.id ?? null;
  const neighbours = useMemo(() => {
    if (!focus) return null;
    const set = new Set([focus]);
    for (const link of data.links) {
      const s = endId(link.source);
      const t = endId(link.target);
      if (s === focus && t) set.add(t);
      if (t === focus && s) set.add(s);
    }
    return set;
  }, [focus, data]);

  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    return new Set(data.nodes.filter((n) => words.every((w) => n.title.toLowerCase().includes(w))).map((n) => n.id));
  }, [query, data]);
  // Local view hides everything outside the selection's neighbourhood without re-running the layout.
  const local = useMemo(() => (selected && depth > 0 ? neighbourhood(data.links, selected.id, depth) : null), [selected, depth, data]);
  // What stays bright: the hovered/selected note's neighbours, else search matches.
  const lit = neighbours ?? matches;
  // Names on the map stay few: hovering names only that note; a selection also names its
  // best-connected neighbours (at most 6), search names its hits.
  const named = useMemo(() => {
    const set = new Set<string>();
    if (hovered) set.add(hovered);
    if (selected) {
      set.add(selected.id);
      if (neighbours && !hovered) {
        const ranked = (data.nodes as Node[]).filter((n) => n.id !== selected.id && neighbours.has(n.id)).sort((a, b) => b.degree - a.degree);
        for (const n of ranked.slice(0, 6)) set.add(n.id);
      }
    }
    if (!focus && matches) for (const id of [...matches].slice(0, 12)) set.add(id);
    return set;
  }, [hovered, selected, neighbours, focus, matches, data]);

  const jumpTo = (node: Node | undefined) => {
    if (!node || typeof node.x !== "number" || typeof node.y !== "number") return;
    setSelected(node);
    // Duration 0: no animations anywhere in the app.
    fg.current?.centerAt(node.x, node.y, 0);
    fg.current?.zoom(2.5, 0);
  };

  useEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) });
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);

  // Zero idle GPU: the loop runs only while the simulation is hot or the user is interacting.
  const wake = useCallback(() => {
    fg.current?.resumeAnimation();
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      if (!engineRunning.current) fg.current?.pauseAnimation();
    }, IDLE_PAUSE_MS);
  }, []);

  // New data reheats the simulation (ticks → onEngineStop → pause); other changes need one redraw.
  useEffect(() => {
    wake();
  }, [data, size, colorBy, focus, style, theme, accent, projectStyles, allLabels, matches, local, named, filtersMode, wake]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !(event.target instanceof HTMLInputElement)) {
        setSelected(null);
        setDepth(0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => () => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
  }, []);

  const otherProjects = projects.filter((p) => p.key !== SHARED_PROJECT_KEY);
  const projectKeys: (string | null)[] = [...otherProjects.map((p) => p.key), SHARED_PROJECT_KEY, null];
  const live = index.filter((n) => filter.includeArchived || n.status !== "archived");
  const countBy = (key: string | null) => live.filter((n) => n.project_key === key).length;
  const typeCount = (type: NoteType) => live.filter((n) => n.type === type).length;
  const toggleType = (type: NoteType) => {
    fitNext.current = true;
    setFilter((f) => ({ ...f, types: f.types.includes(type) ? f.types.filter((t) => t !== type) : [...f.types, type] }));
  };
  const pickProject = (key: string | null) => {
    const value = key === null ? NO_PROJECT : key;
    fitNext.current = true;
    setFilter((f) => ({ ...f, project: f.project === value ? null : value }));
  };
  const projectActive = (key: string | null) => filter.project === null || filter.project === (key === null ? NO_PROJECT : key);
  const font = FONT[style];
  const ink = { ...INK[theme], focus: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || INK[theme].focus };

  return (
    <section className="map">
      <header className="view-head map-head" data-tauri-drag-region>
        <h1>Map</h1>
        <div className="segmented" role="group" aria-label="Color by">
          <button type="button" className={colorBy === "project" ? "active" : ""} onClick={() => setColorBy("project")}>
            By project
          </button>
          <button type="button" className={colorBy === "type" ? "active" : ""} onClick={() => setColorBy("type")}>
            By type
          </button>
        </div>
        <label className="search map-search">
          <Icon name="search" />
          <input
            type="search"
            placeholder="Find a note on the map"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches) jumpTo((data.nodes as Node[]).find((n) => matches.has(n.id)));
              if (e.key === "Escape") setQuery("");
            }}
          />
          {matches && <small>{matches.size}</small>}
        </label>
        <span className="grow" data-tauri-drag-region />
        <button
          type="button"
          className={`toggle-chip map-filters-toggle${filtersMode === "shown" ? " on" : ""}`}
          aria-pressed={filtersMode === "shown"}
          onClick={() => mapFilters.set(filtersMode === "shown" ? "hidden" : "shown")}
        >
          Filters
        </button>
        <span className="map-stats">
          {plural(data.nodes.length, "note")} · {plural(data.links.length, "link")}
          {data.dangling > 0 && ` · ${data.dangling} broken`}
        </span>
      </header>

      <div className={`map-body${filtersMode === "hidden" ? " filters-hidden" : ""}`}>
        <aside className="map-filters">
          <h4>projects</h4>
          <button type="button" className={`map-filter${filter.project === null ? " on" : ""}`} onClick={() => ((fitNext.current = true), setFilter({ ...filter, project: null }))}>
            all
            <small>{live.length}</small>
          </button>
          {projectKeys.map((key) => (
            <button key={key ?? "none"} type="button" className={`map-filter${filter.project !== null && projectActive(key) ? " on" : ""}`} onClick={() => pickProject(key)}>
              <span className="dot" style={{ background: projectColor(key) }} />
              <span className="grow truncate">{key === null ? "no project" : key === SHARED_PROJECT_KEY ? "shared" : projectName(key)}</span>
              <small>{countBy(key)}</small>
            </button>
          ))}
          <h4>types</h4>
          {NoteTypeSchema.options
            .filter((type: NoteType) => typeCount(type) > 0)
            .map((type: NoteType) => (
              <button key={type} type="button" className={`map-filter${filter.types.includes(type) ? " on" : ""}`} onClick={() => toggleType(type)}>
                <span className="dot" style={{ background: TYPE_COLORS[type] }} />
                <span className="grow">{noteTypeLabel[type].toLowerCase()}</span>
                <small>{typeCount(type)}</small>
              </button>
            ))}
        </aside>

        <div
          className="map-canvas"
          ref={host}
          onPointerDown={wake}
          onPointerMove={(e) => {
            if (e.buttons > 0) wake();
          }}
          onWheel={wake}
        >
          <ForceGraph2D<GraphNode, GraphEdge>
            ref={fg}
            width={size.width}
            height={size.height}
            graphData={data}
            backgroundColor="rgba(0,0,0,0)"
            nodeId="id"
            nodeVal="val"
            nodeRelSize={4}
            nodeLabel={() => ""}
            nodeVisibility={(node) => !local || local.has(node.id)}
            linkVisibility={(link) => !local || (local.has(endId(link.source) ?? "") && local.has(endId(link.target) ?? ""))}
            linkColor={(link) => {
              const on = neighbours && neighbours.has(endId(link.source) ?? "") && neighbours.has(endId(link.target) ?? "");
              return on ? ink.linkOn : lit ? ink.linkDim : ink.link;
            }}
            linkWidth={(link) => (neighbours?.has(endId(link.source) ?? "") && neighbours.has(endId(link.target) ?? "") ? 1.4 : 0.7)}
            linkLabel={(link) => linkKindLabel(link.kind)}
            linkDirectionalArrowLength={3}
            linkDirectionalArrowRelPos={1}
            nodeCanvasObject={(node, ctx, scale) => {
              if (typeof node.x !== "number" || typeof node.y !== "number") return;
              const r = 2.5 + Math.sqrt(node.degree) * 1.8;
              const faded = lit !== null && !lit.has(node.id);
              const isFocus = node.id === selected?.id || node.id === hovered;
              ctx.globalAlpha = faded ? 0.18 : 1;
              ctx.fillStyle = colorOf(node);
              ctx.beginPath();
              ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
              ctx.fill();
              // A ring keeps pale colors visible on either canvas.
              ctx.lineWidth = (style === "console" ? 1.5 : 1) / scale;
              ctx.strokeStyle = ink.stroke;
              ctx.stroke();
              if (isFocus) {
                ctx.lineWidth = 2 / scale;
                ctx.strokeStyle = ink.focus;
                ctx.beginPath();
                ctx.arc(node.x, node.y, r + 4 / scale, 0, Math.PI * 2);
                ctx.stroke();
              }
              // Quiet by default: only what you point at, its neighbours and search hits get a name.
              const label = named.has(node.id) || (allLabels && scale > 1.1) || (local !== null && scale > 1.4);
              if (label && !faded) {
                // Name on a pill so it stays readable over links and other dots.
                const px = (style === "console" ? 10.5 : 12) / scale;
                const text = node.title.length > 42 ? `${node.title.slice(0, 40)}…` : node.title;
                ctx.font = `${isFocus ? 600 : 400} ${px}px ${font}`;
                const w = ctx.measureText(text).width;
                const x = node.x + r + 5 / scale;
                const pad = 3 / scale;
                ctx.fillStyle = ink.pill;
                ctx.beginPath();
                ctx.roundRect(x - pad, node.y - px * 0.75, w + pad * 2, px * 1.5, 3 / scale);
                ctx.fill();
                ctx.fillStyle = isFocus ? ink.labelFocus : ink.label;
                ctx.textAlign = "left";
                ctx.textBaseline = "middle";
                ctx.fillText(text, x, node.y);
              }
              ctx.globalAlpha = 1;
            }}
            nodePointerAreaPaint={(node, color, ctx) => {
              if (typeof node.x !== "number" || typeof node.y !== "number") return;
              ctx.fillStyle = color;
              ctx.beginPath();
              ctx.arc(node.x, node.y, 4 + Math.sqrt(node.degree) * 1.8, 0, Math.PI * 2);
              ctx.fill();
            }}
            linkCanvasObjectMode={() => "after"}
            linkCanvasObject={(link, ctx, scale) => {
              // Link kinds only on the focused note's own links.
              if (!selected || hovered || (endId(link.source) !== selected.id && endId(link.target) !== selected.id) || scale < 1.6) return;
              const s = position(link.source);
              const t = position(link.target);
              if (!s || !t) return;
              ctx.font = `${9 / scale}px ${font}`;
              ctx.fillStyle = ink.kind;
              ctx.textAlign = "center";
              ctx.fillText(linkKindLabel(link.kind), (s.x + t.x) / 2, (s.y + t.y) / 2);
            }}
            cooldownTicks={120}
            cooldownTime={2500}
            onEngineTick={() => {
              engineRunning.current = true;
            }}
            onEngineStop={() => {
              engineRunning.current = false;
              if (fitNext.current) {
                fitNext.current = false;
                fg.current?.zoomToFit(0, 48);
              }
              fg.current?.pauseAnimation();
            }}
            onNodeHover={(node) => {
              setHovered(node?.id ?? null);
              if (host.current) host.current.style.cursor = node ? "pointer" : "";
            }}
            onNodeClick={(node) => setSelected(node)}
            onNodeDrag={wake}
            onBackgroundClick={() => (setSelected(null), setDepth(0))}
          />

          <div className="map-tools">
            <div className="segmented" role="group" aria-label="Updated">
              {(["any", "30", "7"] as const).map((value) => (
                <button key={value} type="button" className={recency === value ? "active" : ""} onClick={() => setRecency(value)}>
                  {value === "any" ? "Any time" : `${value} days`}
                </button>
              ))}
            </div>
            <button type="button" className={`toggle-chip${filter.hideOrphans ? " on" : ""}`} aria-pressed={filter.hideOrphans} onClick={() => setFilter({ ...filter, hideOrphans: !filter.hideOrphans })} title="Hide notes with no links">
              Linked only
            </button>
            <button type="button" className={`toggle-chip${filter.includeArchived ? " on" : ""}`} aria-pressed={filter.includeArchived} onClick={() => setFilter({ ...filter, includeArchived: !filter.includeArchived })}>
              Archived
            </button>
            <button type="button" className={`toggle-chip${allLabels ? " on" : ""}`} aria-pressed={allLabels} onClick={() => setAllLabels(!allLabels)} title="Name every note when zoomed in">
              All labels
            </button>
          </div>

          <div className="map-zoom" role="group" aria-label="Zoom">
            <button type="button" title="Zoom in" onClick={() => (fg.current?.zoom((fg.current.zoom() ?? 1) * 1.4, 0), wake())}>
              +
            </button>
            <button type="button" title="Zoom out" onClick={() => (fg.current?.zoom((fg.current.zoom() ?? 1) / 1.4, 0), wake())}>
              −
            </button>
            <button type="button" title="Fit everything in view" onClick={() => (fg.current?.zoomToFit(0, 48), wake())}>
              Fit
            </button>
          </div>

          <div className="map-legend">
            {colorBy === "project"
              ? projectKeys
                  .filter((key) => countBy(key) > 0)
                  .map((key) => (
                    <button key={key ?? "none"} type="button" className={projectActive(key) ? "" : "off"} onClick={() => pickProject(key)}>
                      <span className="dot" style={{ background: projectColor(key) }} />
                      {projectName(key)}
                    </button>
                  ))
              : NoteTypeSchema.options
                  .filter((type: NoteType) => typeCount(type) > 0)
                  .map((type: NoteType) => (
                    <button key={type} type="button" className={filter.types.length === 0 || filter.types.includes(type) ? "" : "off"} onClick={() => toggleType(type)}>
                      <span className="dot" style={{ background: TYPE_COLORS[type] }} />
                      {noteTypeLabel[type]}
                    </button>
                  ))}
          </div>

          {selected && (
            <div className="map-card">
              <span className="map-card-meta">
                <span className="dot" style={{ background: colorOf(selected) }} />
                {noteTypeLabel[selected.type]} · {projectName(selected.project_key)} · {plural(selected.degree, "link")}
              </span>
              <b>{selected.title}</b>
              {summaries.get(selected.id) && <p>{summaries.get(selected.id)}</p>}
              <div className="map-card-row">
                <div className="segmented" role="group" aria-label="Show">
                  {([0, 1, 2] as const).map((value) => (
                    <button key={value} type="button" className={depth === value ? "active" : ""} onClick={() => setDepth(value)} title={value === 0 ? "Whole map" : `Only notes within ${plural(value, "link")}`}>
                      {value === 0 ? "All" : value === 1 ? "Near" : "2 steps"}
                    </button>
                  ))}
                </div>
                <span className="grow" />
                <Button variant="primary" onClick={() => navigate(noteHref(selected.id))}>
                  Open
                </Button>
              </div>
            </div>
          )}
          {data.nodes.length === 0 && <div className="map-empty">No notes match these filters.</div>}
        </div>
      </div>
    </section>
  );
}
