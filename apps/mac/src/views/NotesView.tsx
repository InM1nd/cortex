import { NoteTypeSchema, SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useEffect, useMemo, useState } from "react";
import { AddProjectModal } from "../components/ProjectSelect.tsx";
import { Badge, Button, Empty, ErrorText } from "../components/ui.tsx";
import { noteTypeLabel, projectLabel } from "../labels.ts";
import { createNote, localSearch, matchesNoteFilter, searchNoteIds, type NoteFilter, type NoteIndexRow } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { useClient } from "../state/app.tsx";
import { navigate, noteHref } from "../state/route.ts";
import { useWorkspace } from "../state/workspace.tsx";
import { NoteEditor } from "./NoteEditor.tsx";

export function NotesView({ noteId, promote }: { noteId: string | null; promote: boolean }) {
  const client = useClient();
  const { index, projects, addProject } = useWorkspace();
  const [filter, setFilter] = useState<NoteFilter>({ query: "", project: null, type: null, includeArchived: false });
  const [searchIds, setSearchIds] = useState<string[] | null>(null);
  const [offlineSearch, setOfflineSearch] = useState(false);
  const [addingProject, setAddingProject] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Hybrid search (debounced); falls back to the local index when the server is unreachable.
  useEffect(() => {
    const query = filter.query.trim();
    if (!query) {
      setSearchIds(null);
      setOfflineSearch(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      searchNoteIds(client, filter).then(
        (ids) => {
          if (cancelled) return;
          setSearchIds(ids);
          setOfflineSearch(false);
        },
        () => {
          if (cancelled) return;
          setSearchIds(null);
          setOfflineSearch(true);
        },
      );
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, filter]);

  const notes = useMemo((): NoteIndexRow[] => {
    if (!filter.query.trim()) return index.filter((note) => matchesNoteFilter(note, filter));
    if (searchIds) {
      const byId = new Map(index.map((note) => [note.id, note]));
      return searchIds.flatMap((id) => byId.get(id) ?? []);
    }
    return offlineSearch ? localSearch(index, filter) : [];
  }, [index, filter, searchIds, offlineSearch]);

  const otherProjects = projects.filter((p) => p.key !== SHARED_PROJECT_KEY);

  const newNote = async () => {
    setError(null);
    try {
      const created = await createNote(client, { title: "Новая заметка", type: filter.type ?? "note", project_key: filter.project });
      navigate(noteHref(created.id));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const projectButton = (key: string | null, label: string) => (
    <button
      key={key ?? "__all__"}
      type="button"
      className={`nav-item small${filter.project === key ? " active" : ""}`}
      onClick={() => setFilter({ ...filter, project: key })}
    >
      {label}
    </button>
  );

  return (
    <section className="notes-layout">
      <aside className="notes-projects" aria-label="Проекты">
        <div className="pane-title">Проекты</div>
        {projectButton(null, "Все")}
        {projectButton(SHARED_PROJECT_KEY, projectLabel(SHARED_PROJECT_KEY))}
        {otherProjects.map((p) => projectButton(p.key, projectLabel(p.key)))}
        <button type="button" className="nav-item small add" onClick={() => setAddingProject(true)}>
          + Проект
        </button>
      </aside>

      <div className="notes-list">
        <div className="notes-filters">
          <input
            className="input"
            type="search"
            placeholder="Поиск…"
            value={filter.query}
            onChange={(e) => setFilter({ ...filter, query: e.target.value })}
          />
          <div className="row">
            <select
              className="input"
              value={filter.type ?? ""}
              onChange={(e) => setFilter({ ...filter, type: e.target.value ? NoteTypeSchema.parse(e.target.value) : null })}
            >
              <option value="">Все типы</option>
              {NoteTypeSchema.options.map((type: NoteType) => (
                <option key={type} value={type}>
                  {noteTypeLabel[type]}
                </option>
              ))}
            </select>
            <label className="check small">
              <input type="checkbox" checked={filter.includeArchived} onChange={(e) => setFilter({ ...filter, includeArchived: e.target.checked })} />
              Архив
            </label>
            <Button variant="primary" onClick={() => void newNote()}>
              + Заметка
            </Button>
          </div>
          {offlineSearch && <p className="muted small">Офлайн: поиск по локальному кэшу</p>}
          <ErrorText>{error}</ErrorText>
        </div>
        {notes.length === 0 ? (
          <Empty>{filter.query ? "Ничего не найдено" : "Нет заметок"}</Empty>
        ) : (
          <ul className="note-items">
            {notes.map((note) => (
              <li key={note.id}>
                <a className={`note-item${note.id === noteId ? " active" : ""}`} href={noteHref(note.id)}>
                  <span className="note-item-title">
                    {note.stale && <span title="Устарело">⚠ </span>}
                    {note.title}
                  </span>
                  <span className="note-item-meta">
                    <Badge>{noteTypeLabel[note.type]}</Badge>
                    {note.status !== "active" && <Badge tone={note.status === "archived" ? "faint" : "warning"}>{note.status}</Badge>}
                    <span className="muted small">{projectLabel(note.project_key)}</span>
                  </span>
                  {note.summary && <span className="note-item-summary">{note.summary}</span>}
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="notes-editor">
        {noteId ? <NoteEditor key={noteId} noteId={noteId} promote={promote} /> : <Empty>Выберите заметку слева или создайте новую.</Empty>}
      </div>

      {addingProject && (
        <AddProjectModal
          onClose={() => setAddingProject(false)}
          onAdd={async (key, title) => {
            const created = await addProject(key, title);
            setFilter({ ...filter, project: created.key });
            setAddingProject(false);
          }}
        />
      )}
    </section>
  );
}
