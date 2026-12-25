import { NoteTypeSchema, SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from "react-force-graph-2d";
import { Icon } from "../components/icons.tsx";
import { Button } from "../components/ui.tsx";
import { linkGroupLabel, linkKindLabel, noteTypeLabel, plural, projectColor } from "../labels.ts";
import { NO_PROJECT, buildGraphData, endId, inProject, resolveHomes, typeColor, type GraphEdge, type GraphFilter, type GraphNode } from "../lib/graph.ts";
import {
  boundsOf,
  busiestNote,
  frameId,
  isHomeLink,
  layoutFocus,
  layoutIslands,
  layoutLanes,
  projectBundles,
  projectRadius,
  type Bounds,
  type Bundle,
  type Frame,
} from "../lib/mapLayout.ts";
import { INK, curvature, frameCount, isFaded, paintFrames, paintLabels, paintNode, type MapEdge, type MapNode, type Scene } from "../lib/mapPaint.ts";
import { navigate, noteHref } from "../state/route.ts";
import { useProjectStyles } from "../lib/projectStyle.ts";
import { mapFilters, mapMode, useAccent, useResolvedTheme, useUiStyle, type MapMode } from "../state/uiStyle.ts";
import { useWorkspace } from "../state/workspace.tsx";

type Node = NodeObject<MapNode>;
type Edge = LinkObject<MapNode, MapEdge>;
type ColorBy = "project" | "type";
type Recency = "any" | "7" | "30";
const DAY_MS = 86_400_000;

/** Idle time after the last input or change before the render loop is paused again. */
const IDLE_PAUSE_MS = 1200;
/** Moving the pointer keeps the loop awake (hover is found on a frame), at most this often. */
const HOVER_WAKE_MS = 50;
const DOUBLE_CLICK_MS = 350;
const PADDING = { side: 40, bottom: 44 };
/** Lanes open at reading size; Fit shows the whole grid. */
const LANES_MIN_ZOOM = 1;

const MODES: { value: MapMode; label: string; title: string }[] = [
  { value: "islands", label: "Islands", title: "Every project is an island; its Shared notes sit on the rim" },
  { value: "overview", label: "Overview", title: "Projects only, and how many links run between them" },
  { value: "lanes", label: "Lanes", title: "Every note by name, in a block per project" },
  { value: "focus", label: "Focus", title: "One note and its neighbours, with the reasons for each link" },
];
const DIRECTED = new Set<MapEdge["kind"]>(["derived_from", "supersedes", "implements"]);
const NO_FILTER: GraphFilter = { project: null, types: [], includeArchived: false, hideOrphans: false };

const projectNodeId = (key: string | null) => `project:${frameId(key)}`;
/** Tooltips are inserted as HTML; link reasons are plain text. */
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function MapView() {
  const style = useUiStyle();
  const theme = useResolvedTheme();
  useAccent(); // Re-read --accent when it changes.
  useProjectStyles(); // Repaint when a project's color changes.
  const filtersMode = mapFilters.use();
  const mode = mapMode.use();
  const { index, links, projects, projectName } = useWorkspace();
  const [filter, setFilter] = useState<GraphFilter>(NO_FILTER);
  const [recency, setRecency] = useState<Recency>("any");
  const [colorBy, setColorBy] = useState<ColorBy>("project");
  const [allLabels, setAllLabels] = useState(false);
  const [crossLinks, setCrossLinks] = useState(false);
  const [sharedAtHome, setSharedAtHome] = useState(true);
  const [query, setQuery] = useState("");
  const [depth, setDepth] = useState<1 | 2>(1);
  /** A note id, or `project:<key>` in Overview. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraphMethods<Node, Edge> | undefined>(undefined);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWake = useRef(0);
  const lastClick = useRef({ id: "", at: 0 });
  /** Where Esc returns to from Focus. */
  const backMode = useRef<"islands" | "lanes">(mode === "lanes" ? "lanes" : "islands");

  // -- Data. The layout depends on notes, links and mode only: filters, search and hover never move a note.
  const homes = useMemo(() => resolveHomes(index, links, projects, sharedAtHome), [index, links, projects, sharedAtHome]);
  const { includeArchived } = filter;
  const all = useMemo(() => buildGraphData(index, links, { ...NO_FILTER, includeArchived }, homes), [index, links, includeArchived, homes]);
  const noteById = useMemo(() => new Map(all.nodes.map((n) => [n.id, n])), [all]);
  const since = useMemo(() => (recency === "any" ? null : new Date(Date.now() - Number(recency) * DAY_MS).toISOString()), [recency]);
  const visible = useMemo(() => buildGraphData(index, links, { ...filter, since }, homes), [index, links, filter, since, homes]);
  const summaries = useMemo(() => new Map(index.map((n) => [n.id, n.summary])), [index]);

  const picked = selectedId === null ? undefined : noteById.get(selectedId);
  const center = useMemo(() => (mode === "focus" ? (picked ?? busiestNote(all.nodes)) : null), [mode, picked, all]);
  const centerId = center?.id ?? null;
  const selectedNote = center ?? (mode === "overview" ? undefined : picked);

  const projectsMap = mode === "islands" || mode === "overview";
  const islands = useMemo(() => (projectsMap ? layoutIslands(all.nodes, all.links, projectName) : null), [projectsMap, all, projectName]);
  const layout = useMemo(() => {
    if (islands) return islands;
    if (mode === "lanes") return layoutLanes(all.nodes);
    return layoutFocus(all.nodes, all.links, centerId ?? "", depth);
  }, [islands, mode, all, centerId, depth]);
  const bundles = useMemo(() => (mode === "overview" ? projectBundles(all.nodes, all.links) : []), [mode, all]);

  const nodes = useMemo((): MapNode[] => {
    if (mode === "overview") return layout.frames.map((frame) => ({ kind: "project", id: projectNodeId(frame.key), x: frame.x, y: frame.y, r: projectRadius(frame), frame }));
    return all.nodes.flatMap((note): MapNode[] => {
      const spot = layout.positions.get(note.id);
      return spot ? [{ kind: "note", id: note.id, ...spot, note }] : [];
    });
  }, [mode, layout, all]);
  const edges = useMemo((): MapEdge[] => {
    if (mode === "overview") {
      return bundles.map(({ a, b, count }) => ({ source: projectNodeId(a), target: projectNodeId(b), kind: "bundle", reason: null, count, cross: true, home: false }));
    }
    return all.links
      .filter((l) => layout.positions.has(l.source) && layout.positions.has(l.target))
      .map(({ source, target, kind, reason }) => ({
        source,
        target,
        kind,
        reason,
        count: 1,
        cross: noteById.get(source)?.homeProject !== noteById.get(target)?.homeProject,
        home: isHomeLink({ source, target, kind }, noteById),
      }));
  }, [mode, layout, all, bundles, noteById]);
  // Copies: react-force-graph writes into its nodes and swaps link ends for node objects.
  const graphData = useMemo(() => ({ nodes: nodes.map((n): Node => ({ ...n })), links: edges.map((e): Edge => ({ ...e })) }), [nodes, edges]);

  // -- What is bright.
  /** Note ids as the ids drawn in this mode. */
  const drawn = useCallback(
    (ids: Iterable<string>) => new Set(mode === "overview" ? [...ids].flatMap((id) => projectNodeId(noteById.get(id)?.homeProject ?? null)) : ids),
    [mode, noteById],
  );
  // Focus reaches across projects on purpose, so the project filter doesn't apply there.
  const passing = useMemo(
    () => (mode === "focus" && filter.project !== null ? buildGraphData(index, links, { ...filter, project: null, since }, homes) : visible).nodes,
    [mode, index, links, filter, since, homes, visible],
  );
  const filtering = (mode !== "focus" && filter.project !== null) || filter.types.length > 0 || since !== null || filter.hideOrphans === true;
  const pass = useMemo(() => (filtering ? drawn(passing.map((n) => n.id)) : null), [filtering, drawn, passing]);
  const hits = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length === 0 ? null : passing.filter((n) => words.every((w) => n.title.toLowerCase().includes(w)));
  }, [query, passing]);
  const matches = useMemo(() => (hits ? drawn(hits.map((n) => n.id)) : null), [hits, drawn]);

  // Hover beats selection; everything not adjacent to it fades back. In Focus the whole picture already is the selection.
  const hoveredId = hovered !== null && nodes.some((n) => n.id === hovered) ? hovered : null;
  const activeId = hoveredId ?? (mode === "focus" ? null : mode === "overview" ? selectedId : (picked?.id ?? null));
  const neighbours = useMemo(() => {
    if (!activeId) return null;
    const set = new Set([activeId]);
    for (const { source, target } of edges) {
      if (source === activeId) set.add(target);
      if (target === activeId) set.add(source);
    }
    return set;
  }, [activeId, edges]);

  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  const scene: Scene = {
    mode,
    style,
    theme,
    accent,
    layout,
    nodes,
    edges,
    colorOf: (node) => (node.kind === "project" ? projectColor(node.frame.key) : colorBy === "project" ? projectColor(node.note.homeProject) : typeColor(node.note.type, theme)),
    projectColor,
    projectName: (key) => (key === SHARED_PROJECT_KEY ? (sharedAtHome ? "Shared, no home" : "Shared") : projectName(key)),
    center: centerId,
    hovered: hoveredId,
    selected: mode === "overview" ? selectedId : (selectedNote?.id ?? null),
    lit: neighbours ?? matches,
    pass,
    near: neighbours,
    matches,
    project: filter.project,
    allLabels,
  };
  const ink = INK[theme];

  // -- Render loop. Zero idle GPU: it runs only for a moment after input or a change.
  const wake = useCallback(() => {
    lastWake.current = performance.now();
    fg.current?.resumeAnimation();
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => fg.current?.pauseAnimation(), IDLE_PAUSE_MS);
  }, []);
  // Every render of this component changes the picture.
  useEffect(wake);
  useEffect(() => () => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
  }, []);

  useEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) });
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);

  // -- Viewport. Duration 0: no animations anywhere in the app.
  /** Fits an area under the toolbar. With `minZoom`, one too big for the window starts at its top left corner. */
  const show = useCallback(
    ({ x0, y0, x1, y1 }: Bounds, minZoom = 0.05) => {
      if (!size || !fg.current) return;
      const top = (tools.current?.offsetHeight ?? 30) + 24;
      const width = Math.max(size.width - PADDING.side * 2, 50);
      const height = Math.max(size.height - top - PADDING.bottom, 50);
      const zoom = Math.max(Math.min(width / (x1 - x0), height / (y1 - y0), 2.4), minZoom);
      const wide = (x1 - x0) * zoom > width + 1;
      const tall = (y1 - y0) * zoom > height + 1;
      fg.current.centerAt(
        wide ? x0 + (size.width / 2 - PADDING.side) / zoom : (x0 + x1) / 2,
        tall ? y0 + (size.height / 2 - top) / zoom : (y0 + y1) / 2 - (top - PADDING.bottom) / 2 / zoom,
        0,
      );
      fg.current.zoom(zoom, 0);
    },
    [size],
  );
  /** The picked project's area, or the whole map. */
  const target = useMemo(() => {
    const frame = mode === "islands" || mode === "lanes" ? layout.frames.find((f) => frameId(f.key) === filter.project && f.key !== SHARED_PROJECT_KEY) : undefined;
    return frame ? boundsOf([frame], 20) : layout.bounds;
  }, [mode, layout, filter.project]);
  // Frame the map when the view changes; later reloads and resizes keep the user's own pan and zoom.
  const view = `${mode}|${centerId ?? ""}|${depth}|${filter.project ?? ""}`;
  const framed = useRef({ view: "", moved: false });
  useEffect(() => {
    if (!size || (framed.current.view === view && framed.current.moved)) return;
    framed.current = { view, moved: false };
    show(target, mode === "lanes" ? LANES_MIN_ZOOM : undefined);
  }, [view, target, size, show, mode]);
  const moved = () => {
    framed.current.moved = true;
    wake();
  };
  const zoomBy = (factor: number) => {
    fg.current?.zoom(fg.current.zoom() * factor, 0);
    moved();
  };

  // -- Moving around.
  const switchMode = (next: MapMode) => {
    if (next === "focus" && mode !== "focus") backMode.current = mode === "lanes" ? "lanes" : "islands";
    // Overview selects projects, the other modes notes.
    if ((next === "overview") !== (mode === "overview")) setSelectedId(null);
    setHovered(null);
    mapMode.set(next);
  };
  const focusOn = (id: string) => {
    switchMode("focus");
    setSelectedId(id);
  };
  const openIsland = (key: string | null) => {
    setFilter((f) => ({ ...f, project: frameId(key) }));
    switchMode("islands");
  };
  /** Select a note and bring it to the middle. */
  const jumpTo = (id: string) => {
    setSelectedId(id);
    const spot = mode === "focus" ? undefined : nodes.find((n) => n.id === id);
    if (!spot || !fg.current) return;
    fg.current.centerAt(spot.x, spot.y, 0);
    fg.current.zoom(Math.max(fg.current.zoom(), 1.4), 0);
    moved();
  };
  const onNodeClick = (id: string) => {
    const now = performance.now();
    const double = lastClick.current.id === id && now - lastClick.current.at < DOUBLE_CLICK_MS;
    lastClick.current = { id: double ? "" : id, at: now };
    if (!double || mode === "focus") return setSelectedId(id);
    const node = nodes.find((n) => n.id === id);
    if (node?.kind === "project") openIsland(node.frame.key);
    else focusOn(id);
  };

  const onEscape = useRef(() => {});
  onEscape.current = () => (mode === "focus" ? switchMode(backMode.current) : setSelectedId(null));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !(event.target instanceof HTMLInputElement)) onEscape.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // -- Sidebar.
  const projectKeys: (string | null)[] = [...projects.filter((p) => p.key !== SHARED_PROJECT_KEY).map((p) => p.key), SHARED_PROJECT_KEY, null];
  const countBy = (key: string | null) => all.nodes.filter((n) => inProject(n, frameId(key))).length;
  const typeCount = (type: NoteType) => all.nodes.filter((n) => n.type === type).length;
  const usedTypes = NoteTypeSchema.options.filter((type: NoteType) => typeCount(type) > 0);
  const toggleType = (type: NoteType) => setFilter((f) => ({ ...f, types: f.types.includes(type) ? f.types.filter((t) => t !== type) : [...f.types, type] }));
  const pickProject = (key: string | null) => {
    // From Focus a project leads back to the map it is on.
    if (mode === "focus") switchMode(backMode.current);
    setFilter((f) => ({ ...f, project: f.project === frameId(key) && mode !== "focus" ? null : frameId(key) }));
  };

  const lines = {
    touches: (link: Edge) => activeId !== null && (endId(link.source) === activeId || endId(link.target) === activeId),
    /** Quiet by default: links between projects and the ones the layout already explains wait for a hover. */
    shown: (link: Edge) => {
      if (mode === "overview" || mode === "focus" || lines.touches(link)) return true;
      if (link.cross) return crossLinks;
      return mode === "islands" && !link.home;
    },
    dim: (link: Edge) => !lines.touches(link) && [link.source, link.target].some((end) => isFaded(scene, endId(end) ?? "")),
  };
  const selectedFrame = mode === "overview" ? layout.frames.find((f) => projectNodeId(f.key) === selectedId) : undefined;

  return (
    <section className="map">
      <header className="view-head map-head" data-tauri-drag-region>
        <h1>Map</h1>
        <div className="segmented" role="group" aria-label="Layout">
          {MODES.map(({ value, label, title }) => (
            <button key={value} type="button" className={mode === value ? "active" : ""} aria-pressed={mode === value} title={title} onClick={() => switchMode(value)}>
              {label}
            </button>
          ))}
        </div>
        <label className="search map-search">
          <Icon name="search" />
          <input
            type="search"
            placeholder="Find a note on the map"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              const first = hits?.[0];
              if (e.key === "Enter" && first) jumpTo(mode === "overview" ? projectNodeId(first.homeProject) : first.id);
              if (e.key === "Escape") setQuery("");
            }}
          />
          {hits && <small>{hits.length}</small>}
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
          {plural(visible.nodes.length, "note")} · {plural(visible.links.length, "link")}
          {visible.dangling > 0 && ` · ${visible.dangling} broken`}
        </span>
      </header>

      <div className={`map-body${filtersMode === "hidden" ? " filters-hidden" : ""}`}>
        <aside className="map-filters">
          <h4>projects</h4>
          <button type="button" className={`map-filter${filter.project === null ? " on" : ""}`} onClick={() => setFilter({ ...filter, project: null })}>
            all
            <small>{all.nodes.length}</small>
          </button>
          {projectKeys.map((key) => (
            <button
              key={key ?? "none"}
              type="button"
              className={`map-filter${filter.project === frameId(key) ? " on" : ""}`}
              title={key === SHARED_PROJECT_KEY ? "Every Shared note, on whichever island it lives" : undefined}
              onClick={() => pickProject(key)}
            >
              <span className={`dot${key === SHARED_PROJECT_KEY ? " dot-hollow" : ""}`} style={key === SHARED_PROJECT_KEY ? { color: projectColor(key) } : { background: projectColor(key) }} />
              <span className="grow truncate">{key === null ? "no project" : key === SHARED_PROJECT_KEY ? "shared" : projectName(key)}</span>
              <small>{countBy(key)}</small>
            </button>
          ))}
          <h4>types</h4>
          {usedTypes.map((type: NoteType) => (
            <button key={type} type="button" className={`map-filter${filter.types.includes(type) ? " on" : ""}`} onClick={() => toggleType(type)}>
              <span className="dot" style={{ background: typeColor(type, theme) }} />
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
            if (e.buttons > 0) framed.current.moved = true;
            if (performance.now() - lastWake.current > HOVER_WAKE_MS) wake();
          }}
          onPointerLeave={() => setHovered(null)}
          // Capture: d3-zoom stops the wheel event at the canvas, so it never bubbles up here.
          onWheelCapture={moved}
        >
          <ForceGraph2D<MapNode, MapEdge>
            ref={fg}
            width={size?.width ?? 800}
            height={size?.height ?? 600}
            graphData={graphData}
            backgroundColor="rgba(0,0,0,0)"
            nodeId="id"
            // Positions are final: no simulation, no dragging. nodeVal/nodeRelSize make arrow tips stop at the painted edge.
            cooldownTicks={0}
            enableNodeDrag={false}
            nodeRelSize={1}
            nodeVal={(node) => node.r ** 2}
            nodeLabel={() => ""}
            nodeCanvasObject={(node, ctx, scale) => paintNode(ctx, scale, scene, node)}
            nodePointerAreaPaint={(node, color, ctx, scale) => {
              ctx.fillStyle = color;
              ctx.beginPath();
              ctx.arc(node.x, node.y, node.r + 3 / scale, 0, Math.PI * 2);
              ctx.fill();
            }}
            onRenderFramePre={(ctx, scale) => paintFrames(ctx, scale, scene)}
            onRenderFramePost={(ctx, scale) => paintLabels(ctx, scale, scene)}
            linkVisibility={lines.shown}
            linkColor={(link) => (lines.dim(link) ? ink.linkDim : lines.touches(link) ? ink.linkOn : ink.link)}
            linkWidth={(link) => (link.kind === "bundle" ? Math.min(12, 1 + Math.sqrt(link.count) * 1.4) : lines.touches(link) ? 1.4 : 0.8)}
            linkCurvature={(link) => curvature(link, mode)}
            linkLineDash={(link) => (link.kind === "duplicates" ? [3, 3] : null)}
            linkDirectionalArrowLength={(link) => (DIRECTED.has(link.kind) ? 4 : 0)}
            linkDirectionalArrowRelPos={1}
            linkLabel={(link) => (link.kind === "bundle" ? plural(link.count, "link") : escapeHtml(link.reason ? `${linkKindLabel(link.kind)}: ${link.reason}` : linkKindLabel(link.kind)))}
            onZoom={wake}
            onNodeHover={(node) => {
              setHovered(node?.id ?? null);
              if (host.current) host.current.style.cursor = node ? "pointer" : "";
            }}
            onNodeClick={(node) => onNodeClick(node.id)}
            onBackgroundClick={() => mode !== "focus" && setSelectedId(null)}
          />

          <div className="map-tools" ref={tools}>
            {mode !== "overview" && (
              <div className="segmented" role="group" aria-label="Color by">
                <button type="button" className={colorBy === "project" ? "active" : ""} onClick={() => setColorBy("project")}>
                  By project
                </button>
                <button type="button" className={colorBy === "type" ? "active" : ""} onClick={() => setColorBy("type")}>
                  By type
                </button>
              </div>
            )}
            <div className="segmented" role="group" aria-label="Updated">
              {(["any", "30", "7"] as const).map((value) => (
                <button key={value} type="button" className={recency === value ? "active" : ""} onClick={() => setRecency(value)}>
                  {value === "any" ? "Any time" : `${value} days`}
                </button>
              ))}
            </div>
            {(mode === "islands" || mode === "lanes") && <Toggle on={crossLinks} onChange={setCrossLinks} label="Cross-links" title="Show all links between projects (hovering a note always shows its own)" />}
            {mode !== "focus" && <Toggle on={sharedAtHome} onChange={setSharedAtHome} label="Shared at home" title="Keep Shared notes with the project they came from; off puts them all together" />}
            <Toggle on={filter.hideOrphans === true} onChange={(hideOrphans) => setFilter({ ...filter, hideOrphans })} label="Linked only" title="Fade notes with no links" />
            <Toggle on={includeArchived} onChange={(value) => setFilter({ ...filter, includeArchived: value })} label="Archived" title="Include archived notes" />
            {mode === "islands" && <Toggle on={allLabels} onChange={setAllLabels} label="All labels" title="Name every note that has room for its name" />}
          </div>

          <div className="map-zoom" role="group" aria-label="Zoom">
            <button type="button" title="Zoom in" onClick={() => zoomBy(1.4)}>
              +
            </button>
            <button type="button" title="Zoom out" onClick={() => zoomBy(1 / 1.4)}>
              −
            </button>
            <button type="button" title="Fit everything in view" onClick={() => (show(layout.bounds), moved())}>
              Fit
            </button>
          </div>

          {/* Islands and blocks carry their project's name; a legend is only needed for types and in Focus. */}
          {mode !== "overview" && (colorBy === "type" || mode === "focus") && (
            <div className="map-legend">
              {colorBy === "type"
                ? usedTypes.map((type: NoteType) => (
                    <button key={type} type="button" className={filter.types.length === 0 || filter.types.includes(type) ? "" : "off"} onClick={() => toggleType(type)}>
                      <span className="dot" style={{ background: typeColor(type, theme) }} />
                      {noteTypeLabel[type]}
                    </button>
                  ))
                : projectKeys
                    .filter((key) => nodes.some((n) => n.kind === "note" && n.note.homeProject === key))
                    .map((key) => (
                      <button key={key ?? "none"} type="button" onClick={() => pickProject(key)}>
                        <span className="dot" style={{ background: projectColor(key) }} />
                        {projectName(key)}
                      </button>
                    ))}
            </div>
          )}

          {selectedNote && (
            <NoteCard
              key={selectedNote.id}
              note={selectedNote}
              summary={summaries.get(selectedNote.id) ?? ""}
              color={mode === "focus" || colorBy === "project" ? projectColor(selectedNote.homeProject) : typeColor(selectedNote.type, theme)}
              links={all.links}
              noteById={noteById}
              projectName={projectName}
              onPick={jumpTo}
            >
              {mode === "focus" ? (
                <div className="segmented" role="group" aria-label="Distance">
                  {([1, 2] as const).map((value) => (
                    <button key={value} type="button" className={depth === value ? "active" : ""} onClick={() => setDepth(value)} title={`Notes within ${plural(value, "link")}`}>
                      {plural(value, "step")}
                    </button>
                  ))}
                </div>
              ) : (
                <Button onClick={() => focusOn(selectedNote.id)}>Focus</Button>
              )}
              <span className="grow" />
              <Button variant="primary" onClick={() => navigate(noteHref(selectedNote.id))}>
                Open note
              </Button>
            </NoteCard>
          )}
          {selectedFrame && (
            <ProjectCard
              frame={selectedFrame}
              name={scene.projectName}
              notes={all.nodes}
              bundles={bundles}
              onPick={(key) => setSelectedId(projectNodeId(key))}
              onOpen={() => openIsland(selectedFrame.key)}
            />
          )}
          {(nodes.length === 0 || visible.nodes.length === 0) && <div className="map-empty">No notes match these filters.</div>}
        </div>
      </div>
    </section>
  );
}

function Toggle({ on, onChange, label, title }: { on: boolean; onChange: (on: boolean) => void; label: string; title: string }) {
  return (
    <button type="button" className={`toggle-chip${on ? " on" : ""}`} aria-pressed={on} title={title} onClick={() => onChange(!on)}>
      {label}
    </button>
  );
}

/** The selected note: what it is, and every link with its direction and reason. */
function NoteCard({
  note,
  summary,
  color,
  links,
  noteById,
  projectName,
  onPick,
  children,
}: {
  note: GraphNode;
  summary: string;
  color: string;
  links: readonly GraphEdge[];
  noteById: ReadonlyMap<string, GraphNode>;
  projectName(key: string | null): string;
  onPick(id: string): void;
  children: ReactNode;
}) {
  const connections = links.flatMap((link) => {
    const out = link.source === note.id;
    if (!out && link.target !== note.id) return [];
    const other = noteById.get(out ? link.target : link.source);
    return other ? [{ other, label: linkGroupLabel(link.kind, out ? "out" : "in"), kind: link.kind, out, reason: link.reason }] : [];
  });
  // Links with something to say come first.
  connections.sort((a, b) => Number(b.reason !== null) - Number(a.reason !== null) || a.label.localeCompare(b.label) || a.other.title.localeCompare(b.other.title));
  return (
    <div className="map-card">
      <span className="map-card-meta">
        <span className="dot" style={{ background: color }} />
        <span className="truncate">
          {noteTypeLabel[note.type]} · {projectName(note.homeProject)}
        </span>
        {note.isShared && note.homeProject !== SHARED_PROJECT_KEY && <span className="map-badge">Shared</span>}
      </span>
      <b>{note.title}</b>
      {summary && <p>{summary}</p>}
      {connections.length > 0 && (
        <div className="map-card-links" role="group" aria-label={plural(connections.length, "link")}>
          {connections.map(({ other, label, kind, out, reason }) => (
            <button key={`${out}:${kind}:${other.id}`} type="button" className="map-link" title={other.title} onClick={() => onPick(other.id)}>
              <small>{label}</small>
              <span className="truncate">{other.title}</span>
              {reason && <em>{reason}</em>}
            </button>
          ))}
        </div>
      )}
      <div className="map-card-row">{children}</div>
    </div>
  );
}

/** Overview: a project's notes by type and the projects it is linked to. */
function ProjectCard({
  frame,
  name,
  notes,
  bundles,
  onPick,
  onOpen,
}: {
  frame: Frame;
  name(key: string | null): string;
  notes: readonly GraphNode[];
  bundles: readonly Bundle[];
  onPick(key: string | null): void;
  onOpen(): void;
}) {
  const own = notes.filter((n) => n.homeProject === frame.key);
  const types = NoteTypeSchema.options
    .map((type: NoteType) => ({ type, count: own.filter((n) => n.type === type).length }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count);
  const linked = bundles
    .flatMap(({ a, b, count }) => (a === frame.key ? [{ key: b, count }] : b === frame.key ? [{ key: a, count }] : []))
    .sort((a, b) => b.count - a.count);
  return (
    <div className="map-card">
      <span className="map-card-meta">
        <span className="dot" style={{ background: projectColor(frame.key) }} />
        {frame.shared > 0 ? `${frameCount(frame)} notes` : plural(frame.own, "note")}
      </span>
      <b>{name(frame.key)}</b>
      <p>{types.map(({ type, count }) => `${noteTypeLabel[type]} ${count}`).join(" · ")}</p>
      {linked.length > 0 ? (
        <div className="map-card-links" role="group" aria-label="Linked projects">
          {linked.map(({ key, count }) => (
            <button key={frameId(key)} type="button" className="map-link" onClick={() => onPick(key)}>
              <small>{plural(count, "link")}</small>
              <span className="truncate">{name(key)}</span>
            </button>
          ))}
        </div>
      ) : (
        <p>No links to other projects.</p>
      )}
      <div className="map-card-row">
        <span className="grow" />
        <Button variant="primary" onClick={onOpen}>
          Open island
        </Button>
      </div>
    </div>
  );
}
