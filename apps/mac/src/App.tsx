import { SHARED_PROJECT_KEY } from "@cortex/core";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { Icon, type IconName } from "./components/icons.tsx";
import { ProjectGlyph, ProjectTile } from "./components/ProjectGlyph.tsx";
import appIcon from "../src-tauri/icons/128x128@2x.png";
import { ProjectEditor } from "./components/ProjectEditor.tsx";
import { AddProjectModal } from "./components/ProjectSelect.tsx";
import { Resizer, savedWidth } from "./components/Resizer.tsx";
import { useProjectStyles } from "./lib/projectStyle.ts";
import { lastShortcut } from "./lib/shortcut.ts";
import { showCaptureWindow, updateGlobalShortcut } from "./lib/tauriBridge.ts";
import { updater, useUpdater } from "./lib/updater.ts";
import { useApp } from "./state/app.tsx";
import { navigate, projectHref, useRoute, type Route } from "./state/route.ts";
import { setSidebarMode, toggleSidebar, useSidebarMode, useUiStyle } from "./state/uiStyle.ts";
import { WorkspaceProvider, useWorkspace } from "./state/workspace.tsx";
import { LoginView } from "./views/LoginView.tsx";
import { MapView } from "./views/MapView.tsx";
import { NotesView } from "./views/NotesView.tsx";
import { ReviewView } from "./views/ReviewView.tsx";
import { SettingsView } from "./views/SettingsView.tsx";

/** Order matters: `⌘1`…`⌘4` jump to these. */
const VIEWS: { view: Route["view"]; label: string; icon: IconName }[] = [
  { view: "review", label: "Review", icon: "review" },
  { view: "notes", label: "Notes", icon: "notes" },
  { view: "map", label: "Map", icon: "map" },
  { view: "settings", label: "Settings", icon: "settings" },
];

/** Expanded sidebar width per skin (icons-only mode stays fixed); mirrored by the clamp() in styles.css. */
const SIDEBAR_WIDTH = { console: { key: "cortex.sidebar.width.console", fallback: 208 }, desk: { key: "cortex.sidebar.width.desk", fallback: 236 } } as const;
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 420;

export function App() {
  const { ready, config, session } = useApp();

  // Rust registers the default hotkey at launch; re-apply the one saved in Settings.
  useEffect(() => {
    const saved = lastShortcut();
    if (saved) void updateGlobalShortcut(saved).catch((e: unknown) => console.warn("shortcut:", e));
  }, []);

  if (!ready) return <div className="splash" data-tauri-drag-region />;
  if (!config || !session) return <LoginView />;
  return (
    <WorkspaceProvider>
      <Workspace />
    </WorkspaceProvider>
  );
}

function Workspace() {
  const route = useRoute();
  const style = useUiStyle();
  const sidebar = useSidebarMode();
  const { outboxError } = useApp();
  const { captures, harvestCount, error } = useWorkspace();
  const [palette, setPalette] = useState(false);
  const shell = useRef<HTMLDivElement>(null);
  const sidebarWidth = savedWidth(SIDEBAR_WIDTH[style].key, SIDEBAR_WIDTH[style].fallback, SIDEBAR_MIN);
  useProjectStyles(); // Project icon/color edits repaint every view.
  const waiting = captures.filter((c) => c.status === "proposed").length + harvestCount;

  // Silent, non-blocking update check once per launch; failures stay quiet.
  useEffect(() => {
    void updater.check(false);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.metaKey || event.altKey || event.ctrlKey) return;
      if (event.shiftKey) {
        if (event.code === "KeyN") {
          event.preventDefault();
          void showCaptureWindow();
        }
        return;
      }
      if (event.code === "KeyK") {
        event.preventDefault();
        setPalette((open) => !open);
        return;
      }
      if (event.code === "Backslash") {
        event.preventDefault();
        toggleSidebar();
        return;
      }
      const target = VIEWS[Number(event.key) - 1];
      if (!target) return;
      event.preventDefault();
      navigate(`#/${target.view}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div ref={shell} className={`shell shell-${style} sidebar-${sidebar}`} style={{ "--sidebar-w": `${sidebarWidth}px` } as CSSProperties}>
      {style === "desk" ? (
        <DeskChrome route={route} waiting={waiting} onSearch={() => setPalette(true)} shell={shell} />
      ) : (
        <ConsoleChrome route={route} waiting={waiting} onSearch={() => setPalette(true)} shell={shell} />
      )}
      <main className="content">
        {outboxError && <div className="banner warn">{outboxError}</div>}
        {error && <div className="banner warn">{error}</div>}
        <RouteView route={route} />
      </main>
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </div>
  );
}

/** Projects for the sidebar (Shared last: it's the catch-all) with their live note counts. */
function useSidebarProjects() {
  const { projects, projectName, index } = useWorkspace();
  const counts = useMemo(() => {
    const map = new Map<string | null, number>();
    for (const note of index) if (note.status !== "archived" && note.status !== "done") map.set(note.project_key, (map.get(note.project_key) ?? 0) + 1);
    return map;
  }, [index]);
  const byName = (a: { key: string }, b: { key: string }) => projectName(a.key).localeCompare(projectName(b.key));
  const ordered = [...projects.filter((p) => p.key !== SHARED_PROJECT_KEY).sort(byName), ...projects.filter((p) => p.key === SHARED_PROJECT_KEY)];
  return { ordered, counts, projectName };
}

/** Desk: a light title row (search, sync) over a floating sidebar card and the view's cards. */
/** Drag handle on the sidebar's right edge; must follow the sidebar element directly (it measures its previous sibling). */
function SidebarResizer({ shell, skin }: { shell: RefObject<HTMLDivElement | null>; skin: keyof typeof SIDEBAR_WIDTH }) {
  const { key, fallback } = SIDEBAR_WIDTH[skin];
  return <Resizer target={shell} storageKey={key} fallback={fallback} variable="--sidebar-w" min={SIDEBAR_MIN} max={SIDEBAR_MAX} label="Resize sidebar" className="resizer sidebar-resizer" />;
}

/** "+ New project" in the sidebar's Projects header; opens the new project's notes. */
function NewProjectModal({ onClose }: { onClose: () => void }) {
  const { addProject } = useWorkspace();
  return (
    <AddProjectModal
      onClose={onClose}
      onAdd={async (key, title) => {
        const created = await addProject(key, title);
        onClose();
        navigate(projectHref(created.key));
      }}
    />
  );
}

function AddProjectButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="group-add" title="New project" aria-label="New project" onClick={onClick}>
      <Icon name="plus" />
    </button>
  );
}

interface ChromeProps {
  route: Route;
  waiting: number;
  onSearch: () => void;
  shell: RefObject<HTMLDivElement | null>;
}

function DeskChrome({ route, waiting, onSearch, shell }: ChromeProps) {
  const mode = useSidebarMode();
  const { ordered, counts, projectName } = useSidebarProjects();
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const activeProject = route.view === "notes" ? route.project : undefined;
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const icons = mode === "icons";

  return (
    <>
      <header className="deskbar" data-tauri-drag-region>
        <span className="deskbar-lead" data-tauri-drag-region>
          <button
            type="button"
            className="icon-btn"
            title={mode === "hidden" ? "Show sidebar (⌘\\)" : "Hide sidebar (⌘\\)"}
            aria-label={mode === "hidden" ? "Show sidebar" : "Hide sidebar"}
            aria-pressed={mode !== "hidden"}
            onClick={toggleSidebar}
          >
            <Icon name="sidebar" />
          </button>
        </span>
        <button type="button" className="desk-search" onClick={onSearch}>
          <Icon name="search" />
          <span className="grow truncate">Search notes or run a command…</span>
          <kbd>⌘K</kbd>
        </button>
        <span className="grow" data-tauri-drag-region />
        <SyncStatus />
      </header>
      {mode !== "hidden" && (
        <nav className="sidebar" aria-label="Sections">
          <Brand />
          <button type="button" className="capture-pill" onClick={() => void showCaptureWindow()} title="Quick capture (⌘⇧N)" aria-label="Quick capture">
            <Icon name="plus" />
            <span className="grow sidebar-label">Quick capture</span>
            <kbd className="sidebar-label">⌘⇧N</kbd>
          </button>
          {VIEWS.slice(0, 3).map(({ view, label, icon }, i) => (
            <NavItem key={view} route={route} view={view} label={label} icon={icon} hint={`⌘${i + 1}`} badge={view === "review" ? waiting : 0} total={view === "notes" ? total : undefined} />
          ))}
          <div className="sidebar-group">
            <span className="sidebar-label">Projects</span>
            <AddProjectButton onClick={() => setAdding(true)} />
          </div>
          {ordered.map((project) => {
            const name = projectName(project.key);
            return (
              <div key={project.key} className={`sidebar-project${activeProject === project.key ? " active" : ""}`}>
                <a href={projectHref(project.key)} title={icons ? name : undefined}>
                  <ProjectTile projectKey={project.key} />
                  <span className="grow truncate sidebar-label">{name}</span>
                  <small className="sidebar-label">{counts.get(project.key) ?? 0}</small>
                </a>
                {!icons && (
                  <button type="button" className="project-edit" title={`Edit ${name}`} aria-label={`Edit ${name}`} onClick={() => setEditing(project.key)}>
                    <Icon name="more" />
                  </button>
                )}
              </div>
            );
          })}
          <div className="sidebar-foot">
            <NavItem route={route} view="settings" label="Settings" icon="settings" hint="⌘4" badge={0} />
            <button
              type="button"
              className="nav-item"
              title={icons ? "Expand sidebar" : "Collapse to icons"}
              aria-label={icons ? "Expand sidebar" : "Collapse to icons"}
              onClick={() => setSidebarMode(icons ? "expanded" : "icons")}
            >
              <Icon name={icons ? "expand" : "collapse"} />
              <span className="grow sidebar-label">Collapse</span>
            </button>
          </div>
        </nav>
      )}
      {mode === "expanded" && <SidebarResizer shell={shell} skin="desk" />}
      {editing && <ProjectEditor projectKey={editing} onClose={() => setEditing(null)} />}
      {adding && <NewProjectModal onClose={() => setAdding(false)} />}
    </>
  );
}

/** App icon + name; the icon file is the one the bundle ships. */
function Brand() {
  return (
    <div className="brand">
      <img className="brand-logo" src={appIcon} alt="" />
      <b className="sidebar-label rail-label">Cortex</b>
    </div>
  );
}

function ConsoleChrome({ route, waiting, onSearch, shell }: ChromeProps) {
  const mode = useSidebarMode();
  const { ordered, counts, projectName } = useSidebarProjects();
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const current = VIEWS.find((v) => v.view === route.view);
  const crumb = route.view === "notes" && route.project ? projectName(route.project) : route.view === "review" ? "all" : null;
  const activeProject = route.view === "notes" ? route.project : undefined;
  const railItem = ({ view, label, icon }: (typeof VIEWS)[number], i: number) => {
    const active = route.view === view;
    return (
      <a
        key={view}
        href={`#/${view}`}
        className={`rail-item${active ? " active" : ""}`}
        title={`${label} (⌘${i + 1})`}
        aria-label={label}
        aria-current={active ? "page" : undefined}
      >
        <Icon name={icon} />
        <span className="rail-label grow">{label}</span>
        {view === "review" && waiting > 0 && (mode === "expanded" ? <span className="count">{waiting > 99 ? "99+" : waiting}</span> : <span className="rail-dot" />)}
      </a>
    );
  };

  return (
    <>
      <header className="cmdbar" data-tauri-drag-region>
        <button
          type="button"
          className="icon-btn cmd-sidebar"
          title={mode === "hidden" ? "Show sidebar (⌘\\)" : "Hide sidebar (⌘\\)"}
          aria-label={mode === "hidden" ? "Show sidebar" : "Hide sidebar"}
          aria-pressed={mode !== "hidden"}
          onClick={toggleSidebar}
        >
          <Icon name="sidebar" />
        </button>
        <span className="crumbs" data-tauri-drag-region>
          <b>{current?.label}</b>
          {crumb && <> / {crumb}</>}
        </span>
        <button type="button" className="cmdbox" onClick={onSearch}>
          <Icon name="search" />
          <span className="grow">Search notes or run a command…</span>
          <kbd>⌘K</kbd>
        </button>
        <SyncStatus />
      </header>
      {mode !== "hidden" && (
        <nav className={`rail rail-${mode}`} aria-label="Sections">
          <Brand />
          {VIEWS.slice(0, 3).map(railItem)}
          {mode === "expanded" && (
            <div className="rail-group">
              Projects
              <AddProjectButton onClick={() => setAdding(true)} />
            </div>
          )}
          {mode === "expanded" &&
            ordered.map((project) => {
              const name = projectName(project.key);
              return (
                <div key={project.key} className={`rail-project${activeProject === project.key ? " active" : ""}`}>
                  <a href={projectHref(project.key)}>
                    <ProjectGlyph projectKey={project.key} />
                    <span className="grow truncate">{name}</span>
                    <small>{counts.get(project.key) ?? 0}</small>
                  </a>
                  <button type="button" className="project-edit" title={`Edit ${name}`} aria-label={`Edit ${name}`} onClick={() => setEditing(project.key)}>
                    <Icon name="more" />
                  </button>
                </div>
              );
            })}
          <div className="rail-foot">
            {railItem(VIEWS[3]!, 3)}
            <button
              type="button"
              className="rail-item"
              title={mode === "expanded" ? "Collapse to icons" : "Expand sidebar"}
              aria-label={mode === "expanded" ? "Collapse to icons" : "Expand sidebar"}
              onClick={() => setSidebarMode(mode === "expanded" ? "icons" : "expanded")}
            >
              <Icon name={mode === "expanded" ? "collapse" : "expand"} />
              <span className="rail-label grow">Collapse</span>
            </button>
          </div>
        </nav>
      )}
      {mode === "expanded" && <SidebarResizer shell={shell} skin="console" />}
      {editing && <ProjectEditor projectKey={editing} onClose={() => setEditing(null)} />}
      {adding && <NewProjectModal onClose={() => setAdding(false)} />}
    </>
  );
}

function NavItem({ route, view, label, icon, hint, badge, total }: { route: Route; view: Route["view"]; label: string; icon: IconName; hint: string; badge: number; total?: number | undefined }) {
  // A project is a filter on Notes, so Notes stays highlighted with it.
  const active = route.view === view;
  return (
    <a className={`nav-item${active ? " active" : ""}`} href={`#/${view}`} title={`${label} (${hint})`} aria-label={label} aria-current={active ? "page" : undefined}>
      <Icon name={icon} />
      <span className="grow sidebar-label">{label}</span>
      {badge > 0 && <span className="count">{badge > 99 ? "99+" : badge}</span>}
      {total !== undefined && <small className="nav-total sidebar-label">{total}</small>}
    </a>
  );
}

/** One line that answers "is my stuff safe?": synced, offline, uploading, failed, or an update. */
function SyncStatus() {
  const { online, outbox: everyone, access } = useApp();
  const outbox = everyone.filter((item) => item.owner_id === access.ownerId);
  const update = useUpdater();
  const failed = outbox.filter((item) => item.state === "failed").length;
  let tone = "ok";
  let text: ReactNode = "All synced";
  if (failed > 0) [tone, text] = ["bad", `${failed} failed to upload`];
  else if (!online) [tone, text] = ["off", outbox.length > 0 ? `Offline · ${outbox.length} waiting` : "Offline"];
  else if (outbox.length > 0) [tone, text] = ["busy", `Uploading ${outbox.length}…`];
  else if (update.status === "available") [tone, text] = ["update", `Update ${update.version} ready`];
  return (
    <button type="button" className={`sync sync-${tone}`} onClick={() => navigate("#/settings")}>
      <span className="sync-dot" />
      {text}
    </button>
  );
}

function RouteView({ route }: { route: Route }) {
  switch (route.view) {
    case "review":
      return <ReviewView />;
    case "notes":
      return <NotesView noteId={route.noteId} promote={route.promote} project={route.project} />;
    case "map":
      return <MapView />;
    case "settings":
      return <SettingsView />;
  }
}
