import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, NoteTypeSchema, estimateTokens, trashDaysLeft, utf8ByteLength, type NoteType } from "@cortex/core";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Dropdown } from "../components/Dropdown.tsx";
import { TagInput } from "../components/TagInput.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { MarkdownEditor } from "../components/MarkdownEditor.tsx";
import { ProjectSelect } from "../components/ProjectSelect.tsx";
import { PromoteModal } from "../components/PromoteModal.tsx";
import { Icon } from "../components/icons.tsx";
import { Button, Counter, ErrorText, LineField } from "../components/ui.tsx";
import { attachmentStatusLabel, cardStatusLabel, formatBytes, formatDate, linkGroupLabel, noteTypeLabel, plural, projectColor, promotionLabel, reuseOutcomeLabel, timeAgo, type Tone } from "../labels.ts";
import { parseTags } from "../lib/accept.ts";
import { readFiles } from "../lib/files.ts";
import { linkReason } from "../lib/graph.ts";
import { saveNoteVersioned, type NotePatch } from "../lib/noteSave.ts";
import { attachmentUrl, deleteLink, fetchNoteDetail, insertLinks, noteWriteApi, uploadNoteAttachment, type NoteDetail, type NoteRow } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { pendingDeliveryHint } from "../lib/promotion.ts";
import { extractWikilinks, resolveWikilinks, wikilinkInserts } from "../lib/wikilinks.ts";
import { useClient, useUserId } from "../state/app.tsx";
import { noteOpenMode, notesInspector, notesList, savedUiStyle } from "../state/uiStyle.ts";
import { navigate, noteHref } from "../state/route.ts";
import { clearDraft, loadDraft, saveDraft, type NoteDraft } from "../lib/drafts.ts";
import { outline } from "../lib/outline.ts";
import { setPinned, usePinnedIds } from "../lib/pins.ts";
import { useWorkspace } from "../state/workspace.tsx";
import { openExternal } from "../lib/links.ts";

interface Fields {
  title: string;
  summary: string;
  type: NoteType;
  project_key: string | null;
  tagText: string;
  body_md: string;
}

function fieldsOf(note: NoteRow): Fields {
  return { title: note.title, summary: note.summary, type: note.type, project_key: note.project_key, tagText: note.tags.join(", "), body_md: note.body_md };
}

function patchOf(fields: Fields): NotePatch {
  return {
    title: fields.title.trim(),
    summary: fields.summary.trim(),
    type: fields.type,
    project_key: fields.project_key,
    tags: parseTags(fields.tagText),
    body_md: fields.body_md,
  };
}

function isDirty(note: NoteRow, fields: Fields): boolean {
  const patch = patchOf(fields);
  return (
    patch.title !== note.title ||
    patch.summary !== note.summary ||
    patch.type !== note.type ||
    patch.project_key !== note.project_key ||
    patch.body_md !== note.body_md ||
    (patch.tags ?? []).join(",") !== note.tags.join(",")
  );
}

type Layout = "edit" | "preview";

/** `backHref`: the list this note was opened from; Delete returns there. */
export function NoteEditor({ noteId, promote, backHref }: { noteId: string; promote: boolean; backHref: string }) {
  const client = useClient();
  const userId = useUserId();
  const { index, projects, projectName, addProject, notesVersion, reload, trashNote, setNoteTrashed } = useWorkspace();
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [fields, setFields] = useState<Fields | null>(null);
  // Desk opens notes as a document to read; Console opens straight into the Markdown source.
  const [layout, setLayout] = useState<Layout>(() => {
    const mode = noteOpenMode.get();
    return mode !== "auto" ? mode : savedUiStyle() === "console" ? "edit" : "preview";
  });
  const [conflict, setConflict] = useState<NoteRow | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [promoting, setPromoting] = useState(promote);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);
  const loaded = useRef(false);
  const inspector = notesInspector.use();
  const listMode = notesList.use();

  const note = detail?.note ?? null;
  const dirty = note !== null && fields !== null && isDirty(note, fields);
  dirtyRef.current = dirty;
  const [restored, setRestored] = useState<NoteDraft | null>(null);
  const [jump, setJump] = useState<{ line: number; nonce: number } | null>(null);
  const pinned = usePinnedIds().includes(noteId);
  const headings = useMemo(() => outline(fields?.body_md ?? ""), [fields?.body_md]);

  // Unsaved edits live on as a local draft (debounced), so leaving the note never loses them.
  useEffect(() => {
    if (!note || !fields) return;
    if (!dirty) {
      clearDraft(noteId);
      return;
    }
    const timer = setTimeout(() => saveDraft(noteId, { fields, baseVersion: note.version, savedAt: new Date().toISOString() }), 400);
    return () => clearTimeout(timer);
  }, [dirty, fields, note, noteId]);

  // Background refreshes (realtime) never overwrite unsaved edits.
  const load = useCallback(async () => {
    try {
      const next = await fetchNoteDetail(client, noteId);
      setDetail(next);
      if (!dirtyRef.current) {
        // First load: bring back a draft left from last time, if it still differs from the note.
        const draft = loaded.current ? null : loadDraft(noteId);
        loaded.current = true;
        if (draft && isDirty(next.note, draft.fields as Fields)) {
          setFields(draft.fields as Fields);
          setRestored(draft);
        } else setFields(fieldsOf(next.note));
      }
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [client, noteId]);

  useEffect(() => {
    void load();
  }, [load, notesVersion]);

  const targets = useMemo(() => index.map(({ id, slug, title, project_key }) => ({ id, slug, title, project_key })), [index]);

  const trash = async () => {
    setBusy("trash");
    setError(null);
    try {
      await trashNote(noteId);
      navigate(backHref);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  };

  const restore = async () => {
    try {
      await setNoteTrashed(noteId, false);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const persist = async (base: { id: string; version: number }, patch: NotePatch, label: string) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const result = await saveNoteVersioned(noteWriteApi(client), base, patch);
      if (result.kind === "invalid") {
        setError(result.problems.join("; "));
        return;
      }
      if (result.kind === "conflict") {
        setConflict(result.latest);
        return;
      }
      setConflict(undefined);
      const saved = result.note;
      setDetail((d) => (d ? { ...d, note: saved } : d));
      setFields(fieldsOf(saved));
      setRestored(null);
      // `[[slug]]` → `relates` links (existing ones untouched; unknown slugs reported).
      const { resolved, unresolved } = resolveWikilinks(extractWikilinks(saved.body_md), targets, saved.project_key, saved.id);
      await insertLinks(client, wikilinkInserts(saved.id, resolved, detail?.outgoing ?? []));
      setNotice(unresolved.length > 0 ? `Saved. No note found for ${unresolved.map((s) => `[[${s}]]`).join(", ")}` : "Saved");
      void reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const save = () => {
    if (note && fields && dirty && busy === null) void persist(note, patchOf(fields), "save");
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  const attach = async (list: Iterable<File>) => {
    const { files, rejected } = await readFiles(list);
    setError(rejected.length > 0 ? rejected.join("; ") : null);
    if (files.length === 0) return;
    setBusy("attach");
    try {
      for (const file of files) await uploadNoteAttachment(client, userId, noteId, file);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const unlink = async (link: NoteDetail["links"][number]) => {
    setBusy("unlink");
    setError(null);
    try {
      const [from, to] = link.direction === "out" ? [noteId, link.id] : [link.id, noteId];
      await deleteLink(client, from, to, link.kind);
      // `links` has no realtime channel: refresh this note and the workspace (map, link counts) by hand.
      await Promise.all([load(), reload()]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) void attach(event.dataTransfer.files);
  };

  if (!detail || !fields || !note) {
    return <div className="editor-pane">{error ? <ErrorText>{error}</ErrorText> : <p className="muted">Loading…</p>}</div>;
  }

  const bytes = utf8ByteLength(fields.body_md);
  const summaryChars = Array.from(fields.summary).length;
  const archived = note.status === "archived";
  const board = detail.promotions[0];
  const outcome = reuseOutcomeLabel(note);
  const implementedBy = detail.links.filter((link) => link.kind === "implements" && link.direction === "in");
  // Delivery problems stay visible with the inspector closed.
  const pendingHint = board ? pendingDeliveryHint(board, detail.environments, formatDate) : null;
  const delivery: { text: string; tone: Tone }[] = [];
  if (board?.error) delivery.push({ text: `Board delivery failed: ${board.error}`, tone: "danger" });
  if (board?.card_status === "cancelled") delivery.push({ text: "Cancelled on board. The note keeps its status.", tone: "danger" });
  if (pendingHint) delivery.push({ text: pendingHint, tone: "warning" });
  // An empty note has nothing to read: show the editor.
  const effectiveLayout = layout === "preview" && !fields.body_md.trim() ? "edit" : layout;

  return (
    <div
      className={`editor-pane${dragging ? " dragging" : ""}`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div className="note-toolbar" data-tauri-drag-region>
        <button
          type="button"
          className="icon-btn"
          aria-pressed={listMode === "shown"}
          title={listMode === "shown" ? "Hide note list" : "Show note list"}
          onClick={() => notesList.set(listMode === "shown" ? "hidden" : "shown")}
        >
          <Icon name="sidebar" />
        </button>
        <span className="note-crumb truncate" data-tauri-drag-region>
          <span className="dot" style={{ background: projectColor(fields.project_key) }} />
          {projectName(fields.project_key)}
          <span className="faint">/</span>
          {noteTypeLabel[fields.type]}
        </span>
        <span className={`save-state${dirty ? " dirty" : ""}`}>{busy === "save" ? "Saving…" : dirty ? "Unsaved · draft kept" : `Saved ${timeAgo(note.updated_at)}`}</span>
        <span className="grow" data-tauri-drag-region />
        <div className="segmented" role="group" aria-label="View">
          {(["edit", "preview"] as const).map((value) => (
            <button key={value} type="button" className={effectiveLayout === value ? "active" : ""} onClick={() => setLayout(value)} title={value === "edit" ? "Edit the Markdown" : "Read the formatted note (double-click to edit)"}>
              {value === "edit" ? "Edit" : "Read"}
            </button>
          ))}
        </div>
        <button type="button" className="icon-btn" title={pinned ? "Unpin from the top of the list" : "Pin to the top of the list"} aria-pressed={pinned} onClick={() => setPinned(noteId, !pinned)}>
          <Icon name="pin" />
        </button>
        <button type="button" className="icon-btn" title="Send to a Tandem board" onClick={() => setPromoting(true)}>
          <Icon name="board" />
        </button>
        <button
          type="button"
          className="icon-btn"
          title={archived ? "Unarchive" : "Archive"}
          aria-pressed={archived}
          disabled={busy !== null}
          onClick={() => void persist(note, { status: archived ? "active" : "archived" }, "archive")}
        >
          <Icon name="archive" />
        </button>
        <button type="button" className="icon-btn" title="Move to Trash" aria-label="Move to Trash" disabled={busy !== null || note.deleted_at !== null} onClick={() => void trash()}>
          <Icon name="trash" />
        </button>
        <button type="button" className="icon-btn" title={inspector === "open" ? "Hide details" : "Show details"} aria-pressed={inspector === "open"} onClick={() => notesInspector.set(inspector === "open" ? "closed" : "open")}>
          <Icon name="info" />
        </button>
        <Button variant="primary" busy={busy === "save"} disabled={!dirty} onClick={save} title="Save (⌘S)">
          Save
        </Button>
      </div>

      <div className={`note-layout${inspector === "open" ? " with-inspector" : ""}`}>
        <div className="note-doc">
          {note.deleted_at !== null && (
            <div className="banner warn row between">
              <span>In Trash — deleted for good in {plural(trashDaysLeft(note.deleted_at), "day")}.</span>
              <Button onClick={() => void restore()}>Restore</Button>
            </div>
          )}
          {conflict !== undefined && (
            <div className="banner warn row between">
              <span>{conflict ? `This note was changed elsewhere (version ${conflict.version}).` : "This note was deleted elsewhere."}</span>
              {conflict && (
                <span className="row">
                  <Button
                    onClick={() => {
                      setDetail({ ...detail, note: conflict });
                      setFields(fieldsOf(conflict));
                      setConflict(undefined);
                    }}
                  >
                    Load Their Version
                  </Button>
                  <Button variant="danger" busy={busy === "overwrite"} onClick={() => void persist(conflict, patchOf(fields), "overwrite")}>
                    Overwrite with Mine
                  </Button>
                </span>
              )}
            </div>
          )}
          {restored && dirty && (
            <div className="note-restored">
              <span className="grow">
                Unsaved changes from {timeAgo(restored.savedAt)} restored.
                {restored.baseVersion !== note.version && ` The note changed since (v${restored.baseVersion} → v${note.version}); saving replaces that version.`}
              </span>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setFields(fieldsOf(note));
                  setRestored(null);
                  clearDraft(noteId);
                }}
              >
                Discard
              </button>
            </div>
          )}
          {archived && <p className="note-archived">Archived — hidden from the note list unless you show archived notes. The archive button brings it back.</p>}
          {delivery.map((item) => (
            <p key={item.text} className={`note-delivery tone-${item.tone}`} role={item.tone === "danger" ? "alert" : "status"}>
              <Icon name="board" />
              <span className="grow">{item.text}</span>
            </p>
          ))}
          {outcome && (
            <div className="note-lifecycle">
              <span className={`note-lifecycle-badge tone-${outcome.tone}`}>{outcome.text}</span>
              {note.reuse_status === "proven" && implementedBy.length > 0 && (
                <span className="truncate">
                  Implemented by{" "}
                  {implementedBy.map((link, i) => (
                    <span key={link.id}>
                      {i > 0 && ", "}
                      <a href={noteHref(link.id)}>{link.title}</a>
                    </span>
                  ))}
                </span>
              )}
              {note.status === "done" && <span className="muted">Hidden from the live note list; kept as project history.</span>}
              <span className="grow" />
              {note.status === "done" && (
                <button type="button" className="link-btn" disabled={busy !== null} onClick={() => void persist(note, { status: "active" }, "status")}>
                  Mark active
                </button>
              )}
            </div>
          )}

          <LineField
            className="title-input"
            value={fields.title}
            onChange={(title) => setFields({ ...fields, title })}
            onEnter={() => document.querySelector<HTMLTextAreaElement>(".summary-input")?.focus()}
            aria-label="Title"
            placeholder="Untitled"
          />
          <div className="summary-row">
            <LineField className="summary-input" value={fields.summary} onChange={(summary) => setFields({ ...fields, summary })} aria-label="Summary" placeholder="Add a one-line summary" />
            {summaryChars > MAX_SUMMARY_CHARS * 0.8 && <Counter value={summaryChars} max={MAX_SUMMARY_CHARS} unit="" />}
          </div>

          <div className={`editor-body layout-${effectiveLayout}`}>
            {effectiveLayout !== "preview" && (
              <MarkdownEditor
                value={fields.body_md}
                onChange={(body_md) => setFields((f) => (f ? { ...f, body_md } : f))}
                targets={targets}
                project={fields.project_key}
                noteId={note.id}
                onSave={() => saveRef.current()}
                jump={jump}
              />
            )}
            {effectiveLayout !== "edit" && (
              <div className="preview" onDoubleClick={() => setLayout("edit")} title="Double-click to edit">
                <Markdown text={fields.body_md} />
              </div>
            )}
          </div>

          <ErrorText>{error}</ErrorText>
          {notice && <p className="muted small">{notice}</p>}

          <footer className="note-status">
            <span>v{note.version}</span>
            <Counter value={bytes} max={MAX_NOTE_BYTES} unit=" B" />
            <span>~{estimateTokens(fields.body_md)} tok</span>
            <span className="grow" />
            <button type="button" className="note-status-link" onClick={() => notesInspector.set("open")}>
              {plural(detail.links.length, "connection")} · {plural(detail.attachments.length, "file")}
            </button>
          </footer>
        </div>

        {inspector === "open" && (
          <aside className="note-inspector" aria-label="Note details">
            <section className="inspector-section">
              <h3>
                <Icon name="notes" /> Properties
              </h3>
              <label className="inspector-row">
                <span>Type</span>
                <Dropdown
                  value={fields.type}
                  options={NoteTypeSchema.options.map((type: NoteType) => ({ value: type, label: noteTypeLabel[type] }))}
                  onChange={(type) => setFields({ ...fields, type })}
                />
              </label>
              <label className="inspector-row">
                <span>Project</span>
                <ProjectSelect value={fields.project_key} projects={projects} onAdd={addProject} onChange={(project_key) => setFields({ ...fields, project_key })} className="select-chip" />
              </label>
              <div className="inspector-row inspector-row-top">
                <span>Tags</span>
                <TagInput tags={parseTags(fields.tagText)} onChange={(tags) => setFields({ ...fields, tagText: tags.join(", ") })} />
              </div>
              <div className="inspector-row">
                <span>Board</span>
                <span className="inspector-board">
                  {board && (
                    <span className={`tone-${promotionLabel[board.status].tone}`} title={board.error ?? `${board.environment_key} · ${formatDate(board.created_at)}`}>
                      {promotionLabel[board.status].text}
                      {board.card_status && ` · ${cardStatusLabel(board.card_status).text}`}
                    </span>
                  )}
                  <button type="button" className="chip-btn" title="Create a card on this project's Tandem board" onClick={() => setPromoting(true)}>
                    <Icon name="board" />
                    {board ? "Again" : "Send to board"}
                  </button>
                </span>
              </div>
              {board?.error && <p className="error small">{board.error}</p>}
            </section>

            {headings.length >= 2 && (
              <section className="inspector-section">
                <h3>
                  <Icon name="rows" /> Outline
                </h3>
                {headings.map((h) => (
                  <button
                    key={`${h.line}:${h.text}`}
                    type="button"
                    className="outline-item"
                    style={{ paddingLeft: 8 + (h.level - Math.min(...headings.map((x) => x.level))) * 12 }}
                    onClick={() => {
                      if (effectiveLayout === "edit") setJump({ line: h.line, nonce: Date.now() });
                      else document.querySelectorAll(".preview :is(h1, h2, h3, h4, h5, h6)")[h.index]?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <span className="truncate">{h.text}</span>
                  </button>
                ))}
              </section>
            )}

            <section className="inspector-section">
              <h3>
                <Icon name="link" /> Connections <small>{detail.links.length}</small>
              </h3>
              {detail.links.length === 0 && <p className="inspector-hint">No connections yet. Type [[ in the text to link another note.</p>}
              {connectionGroups(detail.links).map((group) => (
                <div key={group.label} className="inspector-group">
                  <h4>
                    {group.label} <small>{group.links.length}</small>
                  </h4>
                  {group.links.map((link) => {
                    const reason = linkReason(link.reason);
                    return (
                      <div key={`${link.direction}:${link.id}:${link.kind}`} className="inspector-connection">
                        <a className="inspector-link" href={noteHref(link.id)} title={reason ? `${link.title}\n${reason}` : link.title}>
                          <span className="truncate">{link.title}</span>
                          {reason && <small>{reason}</small>}
                        </a>
                        <button type="button" className="icon-btn" title="Remove connection" aria-label={`Remove connection to ${link.title}`} disabled={busy !== null} onClick={() => void unlink(link)}>
                          <Icon name="close" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </section>

            <section className="inspector-section">
              <h3>
                <Icon name="archive" /> Files <small>{detail.attachments.length}</small>
                <span className="grow" />
                <button type="button" className="icon-btn inspector-add" title="Attach files" disabled={busy === "attach"} onClick={() => fileInput.current?.click()}>
                  <Icon name="plus" />
                </button>
              </h3>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files) void attach(Array.from(e.target.files));
                  e.target.value = "";
                }}
              />
              {busy === "attach" && <p className="inspector-hint">Uploading…</p>}
              {detail.attachments.length === 0 && busy !== "attach" && <p className="inspector-hint">Files attached to this note. Drop PDFs, images, Markdown or code anywhere on the note (up to 25 MB each); Cortex reads and summarizes them.</p>}
              {detail.attachments.map((att) => (
                <div key={att.id} className="inspector-file">
                  <button
                    type="button"
                    className="link-btn truncate"
                    onClick={() => void attachmentUrl(client, att.storage_path).then(openExternal).catch((e: unknown) => setError(errorMessage(e)))}
                  >
                    {att.filename}
                  </button>
                  <span className="inspector-file-meta">
                    {formatBytes(att.bytes)} · <span className={`tone-${attachmentStatusLabel(att.status).tone}`}>{attachmentStatusLabel(att.status).text}</span>
                  </span>
                  {att.summary && <p className="inspector-hint">{att.summary}</p>}
                  {att.error && <p className="error small">{att.error}</p>}
                </div>
              ))}
            </section>

            <section className="inspector-section inspector-info">
              <div className="inspector-row">
                <span>Created</span>
                {formatDate(note.created_at)}
              </div>
              <div className="inspector-row">
                <span>Edited</span>
                {timeAgo(note.updated_at)} · v{note.version}
              </div>
              <div className="inspector-row">
                <span>Size</span>
                {formatBytes(bytes)} · ~{estimateTokens(fields.body_md)} tokens
              </div>
            </section>
          </aside>
        )}
      </div>

      {promoting && (
        <PromoteModal
          client={client}
          note={note}
          onClose={() => setPromoting(false)}
          onDone={() => {
            setPromoting(false);
            void load();
          }}
        />
      )}
    </div>
  );
}

/** Connections grouped by what they mean from this note's side, outgoing groups first. */
function connectionGroups(links: NoteDetail["links"]): { label: string; links: NoteDetail["links"] }[] {
  const groups = new Map<string, NoteDetail["links"]>();
  for (const link of [...links].sort((a, b) => (a.direction === b.direction ? 0 : a.direction === "out" ? -1 : 1))) {
    const label = linkGroupLabel(link.kind, link.direction);
    groups.set(label, [...(groups.get(label) ?? []), link]);
  }
  return [...groups].map(([label, list]) => ({ label, links: list }));
}
