import { useMemo, useState } from "react";
import { noteTypeLabel } from "../labels.ts";
import { createNote } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { showCaptureWindow } from "../lib/tauriBridge.ts";
import { useApp, useClient } from "../state/app.tsx";
import { navigate, noteHref } from "../state/route.ts";
import { setUiStyle, useUiStyle } from "../state/uiStyle.ts";
import { useWorkspace } from "../state/workspace.tsx";

interface Entry {
  id: string;
  label: string;
  hint?: string;
  section: "Notes" | "Commands";
  run: () => void | Promise<void>;
}

/** `⌘K`: jump to any note or run a command. Matches every word, case-insensitive. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const client = useClient();
  const { syncNow } = useApp();
  const { index, projectName } = useWorkspace();
  const style = useUiStyle();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const entries = useMemo((): Entry[] => {
    const commands: Entry[] = [
      { id: "new", label: "New note", hint: "⌘N", section: "Commands", run: async () => navigate(noteHref((await createNote(client, { title: "Untitled note", type: "note", project_key: null })).id)) },
      { id: "capture", label: "Quick capture", hint: "⌘⇧N", section: "Commands", run: () => showCaptureWindow() },
      { id: "review", label: "Go to Review", hint: "⌘1", section: "Commands", run: () => navigate("#/review") },
      { id: "notes", label: "Go to Notes", hint: "⌘2", section: "Commands", run: () => navigate("#/notes") },
      { id: "map", label: "Go to Map", hint: "⌘3", section: "Commands", run: () => navigate("#/map") },
      { id: "secrets", label: "Go to Secrets", hint: "⌘5", section: "Commands", run: () => navigate("#/secrets") },
      { id: "projects", label: "Go to All Projects", section: "Commands", run: () => navigate("#/projects") },
      { id: "trash", label: "Open Trash", section: "Commands", run: () => navigate("#/trash") },
      { id: "settings", label: "Open Settings", hint: "⌘4", section: "Commands", run: () => navigate("#/settings") },
      { id: "sync", label: "Sync now", section: "Commands", run: async () => void (await syncNow()) },
      {
        id: "style",
        label: style === "desk" ? "Switch to Console style" : "Switch to Desk style",
        section: "Commands",
        run: () => setUiStyle(style === "desk" ? "console" : "desk"),
      },
    ];
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (text: string) => words.every((w) => text.toLowerCase().includes(w));
    const notes = index
      .filter((n) => n.status !== "archived" && matches(`${n.title} ${n.slug} ${n.tags.join(" ")}`))
      .slice(0, words.length > 0 ? 8 : 5)
      .map((n): Entry => ({ id: n.id, label: n.title, hint: `${noteTypeLabel[n.type]} · ${projectName(n.project_key)}`, section: "Notes", run: () => navigate(noteHref(n.id)) }));
    return [...notes, ...commands.filter((c) => matches(c.label))];
  }, [client, index, query, style, syncNow]);

  const active = Math.min(cursor, Math.max(entries.length - 1, 0));
  const run = async (entry: Entry | undefined) => {
    if (!entry) return;
    try {
      await entry.run();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          className="palette-input"
          autoFocus
          placeholder="Search notes or run a command…"
          value={query}
          onChange={(e) => (setQuery(e.target.value), setCursor(0))}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
            else if (event.key === "ArrowDown") (event.preventDefault(), setCursor((active + 1) % Math.max(entries.length, 1)));
            else if (event.key === "ArrowUp") (event.preventDefault(), setCursor((active - 1 + entries.length) % Math.max(entries.length, 1)));
            else if (event.key === "Enter") (event.preventDefault(), void run(entries[active]));
          }}
        />
        <ul className="palette-list" role="listbox">
          {entries.length === 0 && <li className="palette-empty">No notes or commands match “{query}”.</li>}
          {entries.map((entry, i) => (
            <li key={entry.id}>
              {(i === 0 || entries[i - 1]?.section !== entry.section) && <div className="palette-section">{entry.section}</div>}
              <button
                type="button"
                role="option"
                aria-selected={i === active}
                className={`palette-item${i === active ? " active" : ""}`}
                onMouseMove={() => setCursor(i)}
                onClick={() => void run(entry)}
              >
                <span className="grow truncate">{entry.label}</span>
                {entry.hint && <span className="palette-hint">{entry.hint}</span>}
              </button>
            </li>
          ))}
        </ul>
        {error && <p className="error palette-error">{error}</p>}
      </div>
    </div>
  );
}
