import { useEffect, type ReactNode } from "react";
import { Count } from "./components/ui.tsx";
import { lastShortcut } from "./lib/shortcut.ts";
import { updateGlobalShortcut } from "./lib/tauriBridge.ts";
import { updater, useUpdater } from "./lib/updater.ts";
import { useApp } from "./state/app.tsx";
import { navigate, useRoute, type Route } from "./state/route.ts";
import { WorkspaceProvider, useWorkspace } from "./state/workspace.tsx";
import { GraphView } from "./views/GraphView.tsx";
import { HarvestView } from "./views/HarvestView.tsx";
import { InboxView } from "./views/InboxView.tsx";
import { LoginView } from "./views/LoginView.tsx";
import { NotesView } from "./views/NotesView.tsx";
import { SettingsView } from "./views/SettingsView.tsx";

export function App() {
  const { ready, config, session } = useApp();

  // Rust registers the default hotkey at launch; re-apply the one saved in Settings.
  useEffect(() => {
    const saved = lastShortcut();
    if (saved) void updateGlobalShortcut(saved).catch((e: unknown) => console.warn("shortcut:", e));
  }, []);

  if (!ready) return <div className="splash">Cortex…</div>;
  if (!config || !session) return <LoginView />;
  return (
    <WorkspaceProvider>
      <Workspace />
    </WorkspaceProvider>
  );
}

function Workspace() {
  const route = useRoute();
  const { online, outbox, outboxError } = useApp();
  const { captures, harvestCount, error } = useWorkspace();
  const proposed = captures.filter((c) => c.status === "proposed").length;
  const failedOutbox = outbox.filter((item) => item.state === "failed").length;
  const update = useUpdater();

  // Silent, non-blocking update check once per launch; failures stay quiet.
  useEffect(() => {
    void updater.check(false);
  }, []);

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Разделы">
        <div className="brand">Cortex</div>
        <NavItem route={route} view="inbox" label="Инбокс" badge={<Count value={proposed} />} />
        <NavItem route={route} view="harvest" label="Ревью Harvest" badge={<Count value={harvestCount} tone="warning" />} />
        <NavItem route={route} view="notes" label="Заметки" />
        <NavItem route={route} view="graph" label="Граф" />
        <NavItem route={route} view="settings" label="Настройки" />
        <div className="sidebar-foot">
          {update.status === "available" && (
            <button type="button" className="outbox-pill update-pill" onClick={() => navigate("#/settings")}>
              Обновление {update.version}
            </button>
          )}
          <div className={`status-dot ${online ? "ok" : "off"}`}>{online ? "Онлайн" : "Офлайн"}</div>
          {outbox.length > 0 && (
            <button type="button" className="outbox-pill" onClick={() => navigate("#/settings")}>
              В очереди: {outbox.length}
              {failedOutbox > 0 && <span className="tone-danger"> · ошибки {failedOutbox}</span>}
            </button>
          )}
        </div>
      </nav>
      <main className="content">
        {outboxError && <div className="banner warn">{outboxError}</div>}
        {error && <div className="banner warn">{error}</div>}
        <RouteView route={route} />
      </main>
    </div>
  );
}

function NavItem({ route, view, label, badge }: { route: Route; view: Route["view"]; label: string; badge?: ReactNode }) {
  const active = route.view === view;
  return (
    <a className={`nav-item${active ? " active" : ""}`} href={`#/${view}`} aria-current={active ? "page" : undefined}>
      <span>{label}</span>
      {badge}
    </a>
  );
}

function RouteView({ route }: { route: Route }) {
  switch (route.view) {
    case "inbox":
      return <InboxView />;
    case "harvest":
      return <HarvestView />;
    case "notes":
      return <NotesView noteId={route.noteId} promote={route.promote} />;
    case "graph":
      return <GraphView />;
    case "settings":
      return <SettingsView />;
  }
}
