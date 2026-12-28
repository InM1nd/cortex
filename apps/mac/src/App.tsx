import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { Icon, type IconName } from "./components/icons.tsx";
import { ProjectGlyph, ProjectTile } from "./components/ProjectGlyph.tsx";
import appIcon from "../src-tauri/icons/128x128@2x.png";
import { ProjectEditor } from "./components/ProjectEditor.tsx";
import { Resizer, savedWidth } from "./components/Resizer.tsx";
import { useProjectStyles } from "./lib/projectStyle.ts";
import { rankProjects } from "./lib/projectActivity.ts";
import { lastShortcut } from "./lib/shortcut.ts";
import { showCaptureWindow, updateGlobalShortcut } from "./lib/tauriBridge.ts";
import { updater, useUpdater } from "./lib/updater.ts";
import { useApp } from "./state/app.tsx";
import { navigate, projectHref, useRoute, type Route } from "./state/route.ts";
import { setSidebarMode, sidebarProjects, toggleSidebar, useSidebarMode, useUiStyle } from "./state/uiStyle.ts";
import { WorkspaceProvider, useWorkspace } from "./state/workspace.tsx";
import { LoginView } from "./views/LoginView.tsx";
import { MapView } from "./views/MapView.tsx";
import { NotesView } from "./views/NotesView.tsx";
import { ReviewView } from "./views/ReviewView.tsx";
import { NewProjectModal, ProjectsView } from "./views/ProjectsView.tsx";
import { SecretsView } from "./views/SecretsView.tsx";
import { SettingsView } from "./views/SettingsView.tsx";
import { TrashView } from "./views/TrashView.tsx";

/** Order matters: `⌘1`…`⌘5` jump to these. */
const VIEWS: { view: Route["view"]; label: string; icon: IconName }[] = [
  { view: "review", label: "Review", icon: "review" },
  { view: "notes", label: "Notes", icon: "notes" },
  { view: "map", label: "Map", icon: "map" },
  { view: "settings", label: "Settings", icon: "settings" },
  { view: "secrets", label: "Secrets", icon: "lock" },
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
  const { captures, harvestCount, error, toast } = useWorkspace();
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
      {toast && (
        <div className="toast" role="status">
          <span className="grow truncate">{toast.text}</span>
          <button type="button" onClick={toast.undo}>
            Undo
          </button>
        </div>
      )}
    </div>
  );
}

/** Sidebar lists this many freshest projects; the rest live on the Projects page (`#/projects`). */
const SIDEBAR_TOP = 10;

/** Freshest projects for the sidebar with live note counts. The open project always stays listed; folded, it's the only one. */
function useSidebarProjects(activeProject: string | null | undefined) {
  const { projects, projectName, index } = useWorkspace();
  const ranked = useMemo(() => rankProjects(projects, index, projectName), [projects, index, projectName]);
  const total = useMemo(() => index.filter((note) => note.status !== "archived" && note.status !== "done").length, [index]);
  const open = sidebarProjects.use() === "open";
  const top = ranked.slice(0, SIDEBAR_TOP);
  const active = ranked.find((r) => r.project.key === activeProject);
  if (active && !top.includes(active)) top.push(active);
  return { ranked, top, shown: open ? top : top.filter((r) => r === active), open, total, projectName };
}

/** "Projects" label that folds the list; the fixed header above the scrolling rows. */
function ProjectsToggle({ open, label }: { open: boolean; label: ReactNode }) {
  return (
    <button type="button" className="group-toggle" aria-expanded={open} title={open ? "Fold projects" : "Show projects"} onClick={() => sidebarProjects.set(open ? "closed" : "open")}>
      <Icon name="chevron" />
      {label}
    </button>
  );
}

/** Desk: a light title row (search, sync) over a floating sidebar card and the view's cards. */
/** Drag handle on the sidebar's right edge; must follow the sidebar element directly (it measures its previous sibling). */
function SidebarResizer({ shell, skin }: { shell: RefObject<HTMLDivElement | null>; skin: keyof typeof SIDEBAR_WIDTH }) {
  const { key, fallback } = SIDEBAR_WIDTH[skin];
  return <Resizer target={shell} storageKey={key} fallback={fallback} variable="--sidebar-w" min={SIDEBAR_MIN} max={SIDEBAR_MAX} label="Resize sidebar" className="resizer sidebar-resizer" />;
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
  const activeProject = route.view === "notes" ? route.project : undefined;
  const { ranked, top, shown, open, total, projectName } = useSidebarProjects(activeProject);
  const trashCount = useWorkspace().trash.length;
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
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
          <NavItem route={route} view="secrets" label="Secrets" icon="lock" hint="⌘5" badge={0} />
          <div className="sidebar-group">
            <ProjectsToggle open={open} label={<>Projects{!open && <small>{ranked.length}</small>}</>} />
            <AddProjectButton onClick={() => setAdding(true)} />
          </div>
          {/* Only the rows scroll: brand, nav and the foot (Settings, Collapse) stay put however many projects there are. Icons mode has no fold toggle, so it lists them all. */}
          <div className="sidebar-projects">
            {(icons ? top : shown).map(({ project, notes }) => {
              const name = projectName(project.key);
              return (
                <div key={project.key} className={`sidebar-project${activeProject === project.key ? " active" : ""}`}>
                  <a href={projectHref(project.key)} title={icons ? name : undefined}>
                    <ProjectTile projectKey={project.key} />
                    <span className="grow truncate sidebar-label">{name}</span>
                    <small className="sidebar-label">{notes}</small>
                  </a>
                  {!icons && (
                    <button type="button" className="project-edit" title={`Edit ${name}`} aria-label={`Edit ${name}`} onClick={() => setEditing(project.key)}>
                      <Icon name="more" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {ranked.length > 0 && (
            <a className={`nav-item sidebar-all${route.view === "projects" ? " active" : ""}`} href="#/projects" title="All projects" aria-label="All projects" aria-current={route.view === "projects" ? "page" : undefined}>
              <Icon name="cards" />
              <span className="grow sidebar-label">All projects</span>
              <small className="nav-total sidebar-label">{ranked.length}</small>
            </a>
          )}
          <div className="sidebar-foot">
            <a className={`nav-item${route.view === "trash" ? " active" : ""}`} href="#/trash" title="Trash" aria-label="Trash" aria-current={route.view === "trash" ? "page" : undefined}>
              <Icon name="trash" />
              <span className="grow sidebar-label">Trash</span>
              {trashCount > 0 && <small className="nav-total sidebar-label">{trashCount}</small>}
            </a>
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
  const activeProject = route.view === "notes" ? route.project : undefined;
  const { ranked, shown, open, projectName } = useSidebarProjects(activeProject);
  const trashCount = useWorkspace().trash.length;
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const current = route.view === "projects" ? { label: "Projects" } : route.view === "trash" ? { label: "Trash" } : VIEWS.find((v) => v.view === route.view);
  const crumb = route.view === "notes" && route.project ? projectName(route.project) : route.view === "review" ? "all" : null;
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
          {railItem(VIEWS[4]!, 4)}
          {mode === "expanded" && (
            <div className="rail-group">
              <ProjectsToggle open={open} label={<>Projects{!open && <small>{ranked.length}</small>}</>} />
              <AddProjectButton onClick={() => setAdding(true)} />
            </div>
          )}
          {mode === "expanded" && (
            <div className="rail-projects">
              {shown.map(({ project, notes }) => {
                const name = projectName(project.key);
                return (
                  <div key={project.key} className={`rail-project${activeProject === project.key ? " active" : ""}`}>
                    <a href={projectHref(project.key)}>
                      <ProjectGlyph projectKey={project.key} />
                      <span className="grow truncate">{name}</span>
                      <small>{notes}</small>
                    </a>
                    <button type="button" className="project-edit" title={`Edit ${name}`} aria-label={`Edit ${name}`} onClick={() => setEditing(project.key)}>
                      <Icon name="more" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {mode === "expanded" && ranked.length > 0 && (
            <a className={`rail-item rail-all${route.view === "projects" ? " active" : ""}`} href="#/projects" aria-current={route.view === "projects" ? "page" : undefined}>
              <Icon name="cards" />
              <span className="rail-label grow">All projects</span>
              <small>{ranked.length}</small>
            </a>
          )}
          <div className="rail-foot">
            <a href="#/trash" className={`rail-item${route.view === "trash" ? " active" : ""}`} title="Trash" aria-label="Trash" aria-current={route.view === "trash" ? "page" : undefined}>
              <Icon name="trash" />
              <span className="rail-label grow">Trash</span>
              {mode === "expanded" && trashCount > 0 && <small>{trashCount}</small>}
            </a>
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
    case "projects":
      return <ProjectsView />;
    case "secrets":
      return <SecretsView secretId={route.secretId} />;
    case "trash":
      return <TrashView />;
    case "settings":
      return <SettingsView />;
  }
}
