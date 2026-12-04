import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, NoteTypeSchema, estimateTokens, utf8ByteLength, type NoteType } from "@cortex/core";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Markdown } from "../components/Markdown.tsx";
import { MarkdownEditor } from "../components/MarkdownEditor.tsx";
import { ProjectSelect } from "../components/ProjectSelect.tsx";
import { PromoteModal } from "../components/PromoteModal.tsx";
import { Badge, Button, Counter, ErrorText } from "../components/ui.tsx";
import { formatBytes, formatDate, noteTypeLabel, promotionLabel } from "../labels.ts";
import { parseTags } from "../lib/accept.ts";
import { readFiles } from "../lib/files.ts";
import { saveNoteVersioned, type NotePatch } from "../lib/noteSave.ts";
import { attachmentUrl, fetchNoteDetail, insertLinks, noteWriteApi, uploadNoteAttachment, type NoteDetail, type NoteRow } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { extractWikilinks, resolveWikilinks, wikilinkInserts } from "../lib/wikilinks.ts";
import { useClient, useUserId } from "../state/app.tsx";
import { noteHref } from "../state/route.ts";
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

type Layout = "edit" | "split" | "preview";

export function NoteEditor({ noteId, promote }: { noteId: string; promote: boolean }) {
  const client = useClient();
  const userId = useUserId();
  const { index, projects, addProject, notesVersion, reload } = useWorkspace();
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [fields, setFields] = useState<Fields | null>(null);
  const [layout, setLayout] = useState<Layout>("split");
  const [conflict, setConflict] = useState<NoteRow | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [promoting, setPromoting] = useState(promote);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);

  const note = detail?.note ?? null;
  const dirty = note !== null && fields !== null && isDirty(note, fields);
  dirtyRef.current = dirty;

  // Background refreshes (realtime) never overwrite unsaved edits.
  const load = useCallback(async () => {
    try {
      const next = await fetchNoteDetail(client, noteId);
      setDetail(next);
      if (!dirtyRef.current) setFields(fieldsOf(next.note));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [client, noteId]);

  useEffect(() => {
    void load();
  }, [load, notesVersion]);

  const targets = useMemo(() => index.map(({ id, slug, title, project_key }) => ({ id, slug, title, project_key })), [index]);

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
      // `[[slug]]` → `relates` links (existing ones untouched; unknown slugs reported).
      const { resolved, unresolved } = resolveWikilinks(extractWikilinks(saved.body_md), targets, saved.project_key, saved.id);
      await insertLinks(client, wikilinkInserts(saved.id, resolved, detail?.outgoing ?? []));
      setNotice(unresolved.length > 0 ? `Сохранено. Не найдены: ${unresolved.map((s) => `[[${s}]]`).join(", ")}` : "Сохранено");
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

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) void attach(event.dataTransfer.files);
  };

  if (!detail || !fields || !note) {
    return <div className="editor-pane">{error ? <ErrorText>{error}</ErrorText> : <p className="muted">Загрузка…</p>}</div>;
  }

  const bytes = utf8ByteLength(fields.body_md);
  const summaryChars = Array.from(fields.summary).length;
  const archived = note.status === "archived";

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
      <input
        className="title-input"
        value={fields.title}
        onChange={(e) => setFields({ ...fields, title: e.target.value })}
        aria-label="Заголовок"
      />
      <div className="meta-grid">
        <label className="field">
          <span>Тип</span>
          <select className="input" value={fields.type} onChange={(e) => setFields({ ...fields, type: NoteTypeSchema.parse(e.target.value) })}>
            {NoteTypeSchema.options.map((type: NoteType) => (
              <option key={type} value={type}>
                {noteTypeLabel[type]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Проект</span>
          <ProjectSelect value={fields.project_key} projects={projects} onAdd={addProject} onChange={(project_key) => setFields({ ...fields, project_key })} />
        </label>
        <label className="field">
          <span>Теги</span>
          <input className="input" value={fields.tagText} placeholder="через запятую" onChange={(e) => setFields({ ...fields, tagText: e.target.value })} />
        </label>
        <label className="field span-3">
          <span className="row between">
            Саммари <Counter value={summaryChars} max={MAX_SUMMARY_CHARS} unit="" />
          </span>
          <input className="input" value={fields.summary} onChange={(e) => setFields({ ...fields, summary: e.target.value })} />
        </label>
      </div>

      {conflict !== undefined && (
        <div className="banner warn row between">
          <span>
            {conflict ? `Заметку изменили в другом месте (версия ${conflict.version}).` : "Заметка удалена в другом месте."}
          </span>
          {conflict && (
            <span className="row">
              <Button
                onClick={() => {
                  setDetail({ ...detail, note: conflict });
                  setFields(fieldsOf(conflict));
                  setConflict(undefined);
                }}
              >
                Загрузить их версию
              </Button>
              <Button variant="danger" busy={busy === "overwrite"} onClick={() => void persist(conflict, patchOf(fields), "overwrite")}>
                Перезаписать моей
              </Button>
            </span>
          )}
        </div>
      )}

      <div className="editor-toolbar row between">
        <div className="row">
          <Counter value={bytes} max={MAX_NOTE_BYTES} unit=" Б" />
          <span className="muted small">~{estimateTokens(fields.body_md)} tok</span>
          <span className="muted small">v{note.version}</span>
          {dirty && <Badge tone="warning">не сохранено</Badge>}
        </div>
        <div className="segmented" role="group" aria-label="Вид">
          {(["edit", "split", "preview"] as const).map((value) => (
            <button key={value} type="button" className={layout === value ? "active" : ""} onClick={() => setLayout(value)}>
              {value === "edit" ? "Редактор" : value === "split" ? "Сплит" : "Превью"}
            </button>
          ))}
        </div>
      </div>

      <div className={`editor-body layout-${layout}`}>
        {layout !== "preview" && (
          <MarkdownEditor
            value={fields.body_md}
            onChange={(body_md) => setFields((f) => (f ? { ...f, body_md } : f))}
            targets={targets}
            project={fields.project_key}
            noteId={note.id}
            onSave={() => saveRef.current()}
          />
        )}
        {layout !== "edit" && (
          <div className="preview">
            <Markdown text={fields.body_md} />
          </div>
        )}
      </div>

      <ErrorText>{error}</ErrorText>
      {notice && <p className="muted small">{notice}</p>}

      <div className="row between editor-actions">
        <div className="row">
          <Button variant={archived ? "secondary" : "ghost"} busy={busy === "archive"} onClick={() => void persist(note, { status: archived ? "active" : "archived" }, "archive")}>
            {archived ? "Вернуть" : "Архивировать"}
          </Button>
          <Button onClick={() => setPromoting(true)}>На доску</Button>
        </div>
        <Button variant="primary" busy={busy === "save"} disabled={!dirty} onClick={save} title="⌘S">
          Сохранить
        </Button>
      </div>

      <section className="attachments">
        <div className="row between">
          <h3>Вложения</h3>
          <Button variant="ghost" busy={busy === "attach"} onClick={() => fileInput.current?.click()}>
            Прикрепить
          </Button>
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
        </div>
        <p className="muted small">Перетащите файлы на заметку (PDF, изображения, markdown, код — до 25 МБ).</p>
        {detail.attachments.map((att) => (
          <div key={att.id} className="attachment">
            <div className="row between">
              <button
                type="button"
                className="link-btn"
                onClick={() => void attachmentUrl(client, att.storage_path).then(openExternal).catch((e: unknown) => setError(errorMessage(e)))}
              >
                {att.filename}
              </button>
              <span className="row">
                <span className="muted small">{formatBytes(att.bytes)}</span>
                <Badge tone={att.status === "ready" ? "success" : att.status === "failed" ? "danger" : "accent"}>{att.status}</Badge>
              </span>
            </div>
            {att.summary && <p className="small">{att.summary}</p>}
            {att.error && <p className="error small">{att.error}</p>}
          </div>
        ))}
      </section>

      {detail.links.length > 0 && (
        <section>
          <h3>Связи</h3>
          <ul className="list">
            {detail.links.map((link) => (
              <li key={`${link.direction}:${link.id}:${link.kind}`}>
                <span className="muted small">{link.direction === "out" ? `${link.kind} →` : `← ${link.kind}`}</span>{" "}
                <a href={noteHref(link.id)}>{link.title}</a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail.promotions.length > 0 && (
        <section>
          <h3>На доске</h3>
          {detail.promotions.map((p) => (
            <p key={p.id} className="row small">
              <Badge tone={promotionLabel[p.status].tone}>{promotionLabel[p.status].text}</Badge>
              <span className="muted">
                {p.environment_key} · {formatDate(p.created_at)}
                {p.card_status && ` · ${p.card_status}`}
              </span>
              {p.error && <span className="error">{p.error}</span>}
            </p>
          ))}
        </section>
      )}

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
