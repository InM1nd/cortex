import { NoteTypeSchema, SHARED_PROJECT_KEY, type NoteType } from "@cortex/core";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { Icon } from "../components/icons.tsx";
import { Popover } from "../components/Popover.tsx";
import { ProjectGlyph } from "../components/ProjectGlyph.tsx";
import { Dropdown } from "../components/Dropdown.tsx";
import { Resizer, savedWidth } from "../components/Resizer.tsx";
import { Button, Empty, ErrorText } from "../components/ui.tsx";
import { groupNotes, noteStatusLabel, noteTypeLabel, plural, projectColor, relativeTime, type NoteGrouping } from "../labels.ts";
import { parseTags } from "../lib/accept.ts";
import { useDraftIds } from "../lib/drafts.ts";
import { projectByRef } from "../lib/graph.ts";
import { rangeBetween, setPinned, usePinnedIds } from "../lib/pins.ts";
import { notesDensity, notesGrouping, notesList } from "../state/uiStyle.ts";
import {
  addTagToNotes,
  bulkUpdateNotes,
  createNote,
  isProven,
  localSearch,
  matchesLifecycle,
  matchesNoteFilter,
  needsReuseReview,
  searchNoteIds,
  type NoteFilter,
  type NoteIndexRow,
  type NoteLifecycle,
} from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { useClient } from "../state/app.tsx";
import { navigate, noteHref, projectHref } from "../state/route.ts";
import { useWorkspace } from "../state/workspace.tsx";
import { NoteEditor } from "./NoteEditor.tsx";

const WIDTH_KEY = "cortex.notes.width";
const DEFAULT_WIDTH = 320;
const GROUP_LABEL: Record<NoteGrouping, string> = { date: "Date", project: "Project", type: "Type", none: "None" };
type Sort = "edited" | "title" | "links";
const SORT_LABEL: Record<Sort, string> = { edited: "Last edited", title: "Title A–Z", links: "Most linked" };
const LIFECYCLE_LABEL: Record<NoteLifecycle, string> = { done: "Done", proven: "Proven", review: "Needs reuse review" };


export function NotesView({ noteId, promote, project }: { noteId: string | null; promote: boolean; project: string | null }) {
  const client = useClient();
  const { index, links, projects, projectName, reload } = useWorkspace();
  const [query, setQuery] = useState("");
  const [type, setType] = useState<NoteType | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [lifecycle, setLifecycle] = useState<NoteLifecycle | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("edited");
  const [searchIds, setSearchIds] = useState<string[] | null>(null);
  const [offlineSearch, setOfflineSearch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const section = useRef<HTMLElement>(null);
  const drafts = useDraftIds();
  const pins = usePinnedIds();
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkTag, setBulkTag] = useState("");
  const density = notesDensity.use();
  const grouping = notesGrouping.use();
  const listMode = notesList.use();
  const [width] = useState(() => savedWidth(WIDTH_KEY, DEFAULT_WIDTH));
  // The project filter lives in the URL so the Desk sidebar can link straight to it.
  const filter: NoteFilter = useMemo(() => ({ query, project, type, includeArchived, lifecycle }), [query, project, type, includeArchived, lifecycle]);

  // Hybrid search (debounced); falls back to the local index when the server is unreachable.
  useEffect(() => {
    const trimmed = filter.query.trim();
    if (!trimmed) {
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

  const linkCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const link of links) for (const id of [link.from_id, link.to_id]) map.set(id, (map.get(id) ?? 0) + 1);
    return map;
  }, [links]);

  // Search keeps its relevance order; the index already arrives newest first.
  const sorted = useCallback(
    (list: NoteIndexRow[]) => {
      if (sort === "title") return [...list].sort((a, b) => a.title.localeCompare(b.title));
      if (sort === "links") return [...list].sort((a, b) => (linkCount.get(b.id) ?? 0) - (linkCount.get(a.id) ?? 0));
      return list;
    },
    [sort, linkCount],
  );

  const notes = useMemo((): NoteIndexRow[] => {
    let list: NoteIndexRow[];
    if (!filter.query.trim()) list = index.filter((note) => matchesNoteFilter(note, filter));
    else if (searchIds) {
      const byId = new Map(index.map((note) => [note.id, note]));
      list = searchIds.flatMap((id) => byId.get(id) ?? []).filter((note) => matchesLifecycle(note, lifecycle));
    } else list = offlineSearch ? localSearch(index, filter) : [];
    if (tag) list = list.filter((note) => note.tags.includes(tag));
    return filter.query.trim() ? list : sorted(list);
  }, [index, filter, searchIds, offlineSearch, tag, sorted, lifecycle]);

  // A project also lists the Shared notes harvested from its repo (not while searching: search is per project).
  const fromShared = useMemo((): NoteIndexRow[] => {
    if (!project || project === SHARED_PROJECT_KEY || filter.query.trim()) return [];
    const sharedFilter = { ...filter, project: SHARED_PROJECT_KEY };
    // A repo may be known to its project under an alias.
    const isHome = (repo: string | null | undefined) => Boolean(repo) && (projectByRef(repo, projects)?.key ?? repo) === project;
    return sorted(index.filter((note) => isHome(note.origin_repo) && matchesNoteFilter(note, sharedFilter) && (!tag || note.tags.includes(tag))));
  }, [index, project, projects, filter, tag, sorted]);

  // Counts follow the lens: done notes count only while a lifecycle filter shows them.
  const counted = useCallback((note: NoteIndexRow) => note.status !== "archived" && matchesLifecycle(note, lifecycle), [lifecycle]);
  const typeCounts = useMemo(() => {
    const map = new Map<NoteType, number>();
    for (const note of index) if (counted(note)) map.set(note.type, (map.get(note.type) ?? 0) + 1);
    return map;
  }, [index, counted]);
  const lifecycleCounts = useMemo(
    (): Record<NoteLifecycle, number> => ({
      done: index.filter((n) => n.status === "done").length,
      proven: index.filter((n) => n.status !== "archived" && isProven(n)).length,
      review: index.filter(needsReuseReview).length,
    }),
    [index],
  );

  // Tags worth filtering by: the most used ones first.
  const topTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of index) if (counted(note)) for (const t of note.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 200);
  }, [index, counted]);

  const otherProjects = projects.filter((p) => p.key !== SHARED_PROJECT_KEY);
  const activeFilters = [type, tag, includeArchived, lifecycle].filter(Boolean).length;

  const newNote = async () => {
    setError(null);
    try {
      const created = await createNote(client, { title: "Untitled note", type: type ?? "note", project_key: project });
      navigate(noteHref(created.id));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  // ⌘N new note; ⌘F focuses search.
  const newNoteRef = useRef(newNote);
  newNoteRef.current = newNote;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      // `code`, not `key`: works with a Cyrillic layout active.
      if (event.code === "KeyN") {
        event.preventDefault();
        void newNoteRef.current();
      } else if (event.code === "KeyF") {
        event.preventDefault();
        searchInput.current?.focus();
        searchInput.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Search results keep rank order; a plain list is grouped as chosen.
  // Pinned notes sit in their own group on top (not while searching: rank order wins there).
  const groups = useMemo((): { key: string; title?: string; pinned?: boolean; project?: string | null; type?: NoteType; notes: NoteIndexRow[] }[] => {
    const searching = Boolean(query.trim());
    const pinnedSet = new Set(searching ? [] : pins);
    const byId = new Map(notes.map((n) => [n.id, n]));
    const pinned = [...pinnedSet].flatMap((id) => byId.get(id) ?? []);
    const rest = groupNotes(
      notes.filter((n) => !pinnedSet.has(n.id)),
      searching ? "none" : grouping,
      { projectOrder: [...otherProjects.map((p) => p.key), SHARED_PROJECT_KEY], typeOrder: NoteTypeSchema.options },
    );
    const shared = fromShared.length > 0 ? [{ key: "from-shared", title: "From this project in Shared", project: SHARED_PROJECT_KEY, notes: fromShared }] : [];
    // With a second group the plain "all" list needs a heading too.
    const named = pinned.length > 0 || shared.length > 0 ? rest.map((g) => (g.key === "all" ? { ...g, key: "Notes" } : g)) : rest;
    return [...(pinned.length > 0 ? [{ key: "Pinned", pinned: true, notes: pinned }] : []), ...named, ...shared];
  }, [notes, fromShared, query, grouping, projects, pins]);
  const order = useMemo(() => groups.flatMap((g) => g.notes.map((n) => n.id)), [groups]);

  // ⌘-click toggles a note in the selection, ⇧-click selects a range; a plain click just opens it.
  const onRowClick = (event: ReactMouseEvent, id: string) => {
    if (event.metaKey) {
      event.preventDefault();
      setSelection((set) => {
        const next = new Set(set);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      setAnchor(id);
    } else if (event.shiftKey) {
      event.preventDefault();
      setSelection(new Set(rangeBetween(order, anchor ?? noteId, id)));
    } else {
      setSelection(new Set());
      setAnchor(id);
    }
  };
  const selectedNotes = [...notes, ...fromShared].filter((n) => selection.has(n.id));
  const bulk = async (action: () => Promise<void>) => {
    setBulkBusy(true);
    setError(null);
    try {
      await action();
      setSelection(new Set());
      void reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <section ref={section} className={`notes${listMode === "hidden" ? " list-hidden" : ""}`} style={{ "--list-w": `${width}px` } as CSSProperties}>
      {listMode === "shown" && (
        <div className={`notes-list density-${density}`}>
          <div className="notes-tools" data-tauri-drag-region>
            <div className="notes-search-row">
              <label className="search">
                <Icon name="search" />
                <input ref={searchInput} type="search" placeholder="Search notes" value={query} onChange={(e) => setQuery(e.target.value)} />
                <kbd>⌘F</kbd>
              </label>
              <Button variant="primary" className="new-note" title="New note (⌘N)" onClick={() => void newNote()}>
                <Icon name="plus" />
              </Button>
            </div>
            {offlineSearch && <p className="muted small">Offline — searching the local cache</p>}
            <ErrorText>{error}</ErrorText>
          </div>
          <div className="notes-view">
            <span className="grow truncate">{plural(notes.length + fromShared.length, "note")}</span>
            <Popover
              title="Filter notes"
              align="start"
              label={<>Filter{activeFilters > 0 && <span className="filter-count">{activeFilters}</span>}</>}
              className={`select-chip view-chip filter-chip${activeFilters > 0 ? " on" : ""}`}
            >
              <div className="popover-section">
                <h4>Type</h4>
                <Dropdown
                  className={`select-chip${type ? " on" : ""}`}
                  title="Type"
                  value={type ?? ""}
                  options={[
                    { value: "", label: "All types" },
                    ...NoteTypeSchema.options.map((t: NoteType) => ({ value: t, label: noteTypeLabel[t], hint: String(typeCounts.get(t) ?? 0) })),
                  ]}
                  onChange={(next) => setType(next ? NoteTypeSchema.parse(next) : null)}
                />
              </div>
              <div className="popover-section">
                <h4>Tag</h4>
                <Dropdown
                  className={`select-chip${tag ? " on" : ""}`}
                  title="Tag"
                  value={tag ?? ""}
                  label={tag ? `#${tag}` : "All tags"}
                  options={[{ value: "", label: "All tags" }, ...topTags.map(([t, count]) => ({ value: t, label: `#${t}`, hint: String(count) }))]}
                  onChange={(next) => setTag(next || null)}
                />
              </div>
              <div className="popover-section">
                <h4>Finished work</h4>
                {(Object.keys(LIFECYCLE_LABEL) as NoteLifecycle[]).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`popover-option${lifecycle === value ? " on" : ""}`}
                    aria-pressed={lifecycle === value}
                    onClick={() => setLifecycle(lifecycle === value ? null : value)}
                  >
                    {LIFECYCLE_LABEL[value]}
                    <span className="muted small">{lifecycleCounts[value]}</span>
                    {lifecycle === value && <span aria-hidden>✓</span>}
                  </button>
                ))}
              </div>
              <div className="popover-section">
                <button type="button" className={`popover-option${includeArchived ? " on" : ""}`} aria-pressed={includeArchived} onClick={() => setIncludeArchived(!includeArchived)}>
                  Show archived
                  {includeArchived && <span aria-hidden>✓</span>}
                </button>
              </div>
              {activeFilters > 0 && (
                <button
                  type="button"
                  className="link-btn notes-clear"
                  onClick={() => {
                    setType(null);
                    setTag(null);
                    setIncludeArchived(false);
                    setLifecycle(null);
                  }}
                >
                  Clear filters
                </button>
              )}
            </Popover>
            <Popover title="Sort, group and density" label={<><Icon name="rows" /><span className="truncate">{SORT_LABEL[sort]}{grouping !== "none" && ` · by ${GROUP_LABEL[grouping].toLowerCase()}`}</span></>} className="select-chip view-chip">
              <div className="popover-section">
                <h4>Sort by</h4>
                {(Object.keys(SORT_LABEL) as Sort[]).map((value) => (
                  <button key={value} type="button" className={`popover-option${sort === value ? " on" : ""}`} disabled={Boolean(query.trim())} onClick={() => setSort(value)}>
                    {SORT_LABEL[value]}
                    {sort === value && <span aria-hidden>✓</span>}
                  </button>
                ))}
              </div>
              <div className="popover-section">
                <h4>Group by</h4>
                {(Object.keys(GROUP_LABEL) as NoteGrouping[]).map((value) => (
                  <button key={value} type="button" className={`popover-option${grouping === value ? " on" : ""}`} disabled={Boolean(query.trim())} onClick={() => notesGrouping.set(value)}>
                    {GROUP_LABEL[value]}
                    {grouping === value && <span aria-hidden>✓</span>}
                  </button>
                ))}
              </div>
              <div className="popover-section">
                <h4>Density</h4>
                {(["detailed", "compact"] as const).map((value) => (
                  <button key={value} type="button" className={`popover-option${density === value ? " on" : ""}`} onClick={() => notesDensity.set(value)}>
                    <span className="popover-option-label">
                      <Icon name={value === "detailed" ? "rows" : "lines"} />
                      {value === "detailed" ? "Detailed" : "Compact"}
                    </span>
                    {density === value && <span aria-hidden>✓</span>}
                  </button>
                ))}
              </div>
              {query.trim() && <p className="popover-hint">Search results are sorted by relevance.</p>}
            </Popover>
          </div>
          {notes.length + fromShared.length === 0 ? (
            <Empty>{query ? `No notes match “${query}”.` : "No notes here yet. Press ⌘N to write one."}</Empty>
          ) : (
            <div className="note-items">
              {groups.map((group) => (
                <section key={group.key} className="note-group-section">
                  {group.key !== "all" && (
                    <div className="list-group">
                        {group.pinned && <Icon name="pin" />}
                        {group.project !== undefined && <ProjectGlyph projectKey={group.project} />}
                        <span className="grow truncate">{group.title ?? (group.type ? noteTypeLabel[group.type] : group.project !== undefined ? projectName(group.project) : group.key)}</span>
                        <small>{group.notes.length}</small>
                      </div>
                  )}
                  {group.notes.map((note) => (
                    <a
                      key={note.id}
                      className={`note-item${note.id === noteId ? " active" : ""}${selection.has(note.id) ? " selected" : ""}`}
                      href={noteHref(note.id)}
                      onClick={(e) => onRowClick(e, note.id)}
                      aria-selected={selection.has(note.id) || undefined}
                    >
                      <span className="note-item-head">
                        <span className="dot" style={{ background: projectColor(note.project_key) }} title={projectName(note.project_key)} />
                        <span className="note-item-title truncate">
                          {note.stale && (
                            <span className="tone-warning" title="Stale — may be out of date">
                              ⚠{" "}
                            </span>
                          )}
                          {note.title}
                        </span>
                        {drafts.has(note.id) && (
                          <span className="note-item-draft" title="Unsaved changes kept on this Mac">
                            draft
                          </span>
                        )}
                        <span className="note-item-time">{relativeTime(note.updated_at)}</span>
                      </span>
                      {note.summary && <span className="note-item-summary">{note.summary}</span>}
                      <span className="note-item-meta">
                        <span>{noteTypeLabel[note.type]}</span>
                        {grouping !== "project" && <span>{projectName(note.project_key)}</span>}
                        {note.project_key === SHARED_PROJECT_KEY && note.origin_repo && note.origin_repo !== project && (
                          <span className="note-item-from">from {projectName(note.origin_repo)}</span>
                        )}
                        {note.tags.slice(0, 3).map((tag) => (
                          <span key={tag} className="note-item-tag">
                            #{tag}
                          </span>
                        ))}
                        {note.status !== "active" && <span className={`tone-${noteStatusLabel(note.status).tone}`}>{noteStatusLabel(note.status).text}</span>}
                      </span>
                    </a>
                  ))}
                </section>
              ))}
            </div>
          )}
          {selection.size > 0 && (
            <div className="bulk-bar" role="toolbar" aria-label="Selected notes">
              <div className="bulk-head">
                <b>{plural(selection.size, "note")} selected</b>
                <span className="grow" />
                <button type="button" className="link-btn" onClick={() => setSelection(new Set())}>
                  Clear
                </button>
              </div>
              <div className="bulk-actions">
                <Dropdown
                  title="Move to project"
                  value=""
                  label="Move to…"
                  disabled={bulkBusy}
                  options={[
                    { value: "__none__", label: "No project", dot: projectColor(null) },
                    ...otherProjects.map((p) => ({ value: p.key, label: projectName(p.key), dot: projectColor(p.key) })),
                    { value: SHARED_PROJECT_KEY, label: projectName(SHARED_PROJECT_KEY), dot: projectColor(SHARED_PROJECT_KEY) },
                  ]}
                  onChange={(key) => void bulk(() => bulkUpdateNotes(client, [...selection], { project_key: key === "__none__" ? null : key }))}
                />
                <form
                  className="bulk-tag"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const tag = parseTags(bulkTag)[0];
                    if (tag) void bulk(() => addTagToNotes(client, selectedNotes, tag)).then(() => setBulkTag(""));
                  }}
                >
                  <input value={bulkTag} placeholder="+ tag" aria-label="Add a tag to the selected notes" onChange={(e) => setBulkTag(e.target.value)} disabled={bulkBusy} />
                </form>
                <button
                  type="button"
                  className="chip-btn"
                  disabled={bulkBusy}
                  onClick={() => {
                    const pinAll = selectedNotes.some((n) => !pins.includes(n.id));
                    for (const n of selectedNotes) setPinned(n.id, pinAll);
                    setSelection(new Set());
                  }}
                >
                  <Icon name="pin" />
                  {selectedNotes.some((n) => !pins.includes(n.id)) ? "Pin" : "Unpin"}
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  disabled={bulkBusy}
                  onClick={() => void bulk(() => bulkUpdateNotes(client, [...selection], { status: selectedNotes.every((n) => n.status === "archived") ? "active" : "archived" }))}
                >
                  <Icon name="archive" />
                  {selectedNotes.length > 0 && selectedNotes.every((n) => n.status === "archived") ? "Unarchive" : "Archive"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {listMode === "shown" && <Resizer target={section} storageKey={WIDTH_KEY} fallback={DEFAULT_WIDTH} />}

      <div className="notes-editor">
        {noteId ? (
          <NoteEditor key={noteId} noteId={noteId} promote={promote} backHref={projectHref(project)} />
        ) : (
          <Empty>
            <strong className="empty-title">Pick a note</strong>
            Or press <kbd>⌘N</kbd> to start a new one.
            {listMode === "hidden" && (
              <span className="row" style={{ justifyContent: "center", marginTop: 12 }}>
                <Button onClick={() => notesList.set("shown")}>Show list</Button>
              </span>
            )}
          </Empty>
        )}
      </div>
    </section>
  );
}
