import { NoteTypeSchema, SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from "react-force-graph-2d";
import { Badge, Button } from "../components/ui.tsx";
import { noteTypeLabel, projectLabel } from "../labels.ts";
import { NO_PROJECT, TYPE_COLORS, buildGraphData, type GraphEdge, type GraphFilter, type GraphNode } from "../lib/graph.ts";
import { navigate, noteHref } from "../state/route.ts";
import { useWorkspace } from "../state/workspace.tsx";

type Node = NodeObject<GraphNode>;
type Edge = LinkObject<GraphNode, GraphEdge>;

/** Idle time after the last pointer/wheel input before the render loop is paused again. */
const IDLE_PAUSE_MS = 1200;

const KIND_LABEL: Record<GraphEdge["kind"], string> = {
  relates: "связано",
  derived_from: "выведено из",
  duplicates: "дубликат",
  implements: "реализует",
  supersedes: "заменяет",
};

/** After the first tick the library swaps edge endpoints (ids) for node objects with x/y. */
function position(end: unknown): { x: number; y: number } | null {
  if (typeof end !== "object" || end === null || !("x" in end) || !("y" in end)) return null;
  const { x, y } = end;
  return typeof x === "number" && typeof y === "number" ? { x, y } : null;
}

export function GraphView() {
  const { index, links, projects } = useWorkspace();
  const [filter, setFilter] = useState<GraphFilter>({ project: null, types: [], includeArchived: false });
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const host = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraphMethods<Node, Edge> | undefined>(undefined);
  const engineRunning = useRef(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const data = useMemo(() => buildGraphData(index, links, filter), [index, links, filter]);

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

  // New data reheats the simulation (ticks → onEngineStop → pause); a resize only needs one
  // redraw, which the idle timer pauses again.
  useEffect(() => {
    wake();
  }, [data, size, wake]);

  useEffect(() => () => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
  }, []);

  const toggleType = (type: NoteType) =>
    setFilter((f) => ({ ...f, types: f.types.includes(type) ? f.types.filter((t) => t !== type) : [...f.types, type] }));

  const otherProjects = projects.filter((p) => p.key !== SHARED_PROJECT_KEY);

  return (
    <section className="graph-layout">
      <aside className="graph-filters">
        <div className="pane-title">Фильтры</div>
        <label className="field">
          <span>Проект</span>
          <select
            className="input"
            value={filter.project ?? ""}
            onChange={(e) => setFilter({ ...filter, project: e.target.value === "" ? null : e.target.value })}
          >
            <option value="">Все</option>
            <option value={SHARED_PROJECT_KEY}>{projectLabel(SHARED_PROJECT_KEY)}</option>
            {otherProjects.map((p) => (
              <option key={p.key} value={p.key}>
                {projectLabel(p.key)}
              </option>
            ))}
            <option value={NO_PROJECT}>Без проекта</option>
          </select>
        </label>
        <div className="field">
          <span>Типы</span>
          <div className="chips">
            {NoteTypeSchema.options.map((type: NoteType) => (
              <button
                key={type}
                type="button"
                className={`chip${filter.types.includes(type) ? " active" : ""}`}
                onClick={() => toggleType(type)}
              >
                <span className="dot" style={{ background: TYPE_COLORS[type] }} />
                {noteTypeLabel[type]}
              </button>
            ))}
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={filter.includeArchived} onChange={(e) => setFilter({ ...filter, includeArchived: e.target.checked })} />
          Показывать архив
        </label>
        <p className="muted small">
          Узлов: {data.nodes.length} · связей: {data.links.length}
          {data.dangling > 0 && ` · битых: ${data.dangling}`}
        </p>
        {selected && (
          <div className="card graph-preview">
            <strong>{selected.title}</strong>
            <div className="row">
              <Badge>{noteTypeLabel[selected.type]}</Badge>
              <span className="muted small">{projectLabel(selected.project_key)}</span>
            </div>
            <p className="muted small">Связей: {selected.degree}</p>
            <Button variant="primary" onClick={() => navigate(noteHref(selected.id))}>
              Открыть в редакторе
            </Button>
          </div>
        )}
      </aside>
      <div
        className="graph-canvas"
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
          backgroundColor="#0B0D10"
          nodeId="id"
          nodeVal="val"
          nodeLabel={(node) => node.title}
          nodeColor={(node) => node.color}
          nodeRelSize={4}
          linkColor={() => "rgba(160,167,180,0.35)"}
          linkLabel={(link) => KIND_LABEL[link.kind]}
          linkDirectionalArrowLength={3.5}
          linkDirectionalArrowRelPos={1}
          linkCanvasObjectMode={() => "after"}
          linkCanvasObject={(link, ctx, scale) => {
            if (scale < 2.5) return;
            const s = position(link.source);
            const t = position(link.target);
            if (!s || !t) return;
            ctx.font = `${10 / scale}px -apple-system, sans-serif`;
            ctx.fillStyle = "rgba(160,167,180,0.8)";
            ctx.textAlign = "center";
            ctx.fillText(KIND_LABEL[link.kind], (s.x + t.x) / 2, (s.y + t.y) / 2);
          }}
          cooldownTicks={120}
          cooldownTime={2500}
          onEngineTick={() => {
            engineRunning.current = true;
          }}
          onEngineStop={() => {
            engineRunning.current = false;
            fg.current?.pauseAnimation();
          }}
          onNodeClick={(node) => setSelected(node)}
          onNodeDrag={wake}
          onBackgroundClick={() => setSelected(null)}
        />
      </div>
    </section>
  );
}
