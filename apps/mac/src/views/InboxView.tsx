import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, NoteTypeSchema, TriageResultSchema, type NoteType } from "@cortex/core";
import { useState } from "react";
import { ProjectSelect } from "../components/ProjectSelect.tsx";
import { Badge, Button, Counter, Empty, ErrorText } from "../components/ui.tsx";
import { captureStatusLabel, formatDate, noteTypeLabel } from "../labels.ts";
import { acceptProposal, draftCounters, draftFromProposal, parseTags, validateDraft, type ProposalDraft } from "../lib/accept.ts";
import { supabaseAcceptApi, updateCapture, type CaptureRow, type NoteIndexRow, type ProjectRow } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { useClient } from "../state/app.tsx";
import { navigate, noteHref } from "../state/route.ts";
import { useWorkspace } from "../state/workspace.tsx";

export function InboxView() {
  const { captures, projects, addProject, index, reload } = useWorkspace();
  const titles = new Map(index.map((note) => [note.id, note.title]));
  return (
    <section className="view">
      <header className="view-head">
        <h1>Инбокс</h1>
        <Button variant="ghost" onClick={() => void reload()}>
          Обновить
        </Button>
      </header>
      {captures.length === 0 ? (
        <Empty>Пусто. Новые захваты появятся здесь после триажа.</Empty>
      ) : (
        <div className="stack">
          {captures.map((capture) => (
            <CaptureCard key={`${capture.id}:${capture.status}`} capture={capture} projects={projects} addProject={addProject} titles={titles} onChanged={reload} />
          ))}
        </div>
      )}
    </section>
  );
}

function CaptureCard({
  capture,
  projects,
  addProject,
  titles,
  onChanged,
}: {
  capture: CaptureRow;
  projects: ProjectRow[];
  addProject: (key: string, title: string) => Promise<ProjectRow>;
  titles: Map<string, NoteIndexRow["title"]>;
  onChanged: () => Promise<void>;
}) {
  const client = useClient();
  const [drafts, setDrafts] = useState<ProposalDraft[] | null>(() => {
    const parsed = TriageResultSchema.safeParse(capture.proposal);
    return parsed.success ? parsed.data.items.map(draftFromProposal) : null;
  });
  const [busy, setBusy] = useState<"accept" | "promote" | "discard" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const status = captureStatusLabel[capture.status];
  const text = capture.transcript ?? capture.raw_text ?? "";

  const run = async (kind: NonNullable<typeof busy>, action: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
      await onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const accept = (promote: boolean) =>
    run(promote ? "promote" : "accept", async () => {
      if (!drafts) return;
      const result = await acceptProposal(supabaseAcceptApi(client), capture.id, drafts);
      const first = result.noteIds[0];
      if (promote && first) navigate(noteHref(first, true));
    });

  const update = (index: number, patch: Partial<ProposalDraft>) =>
    setDrafts((current) => current?.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)) ?? null);

  return (
    <article className="card">
      <header className="row between">
        <div className="row">
          <Badge tone={status.tone}>{status.text}</Badge>
          <span className="muted small">
            {capture.kind === "audio" ? "Голос" : "Текст"} · {capture.source} · {formatDate(capture.created_at)}
          </span>
        </div>
      </header>
      {text && <p className="capture-text">{text.length > 600 ? `${text.slice(0, 600)}…` : text}</p>}
      {capture.status === "failed" && <p className="error">{capture.error ?? "Ошибка обработки"}</p>}

      {capture.status === "proposed" && drafts && (
        <div className="stack">
          {drafts.map((draft, index) => (
            <DraftEditor
              key={index}
              draft={draft}
              multiple={drafts.length > 1}
              projects={projects}
              addProject={addProject}
              titles={titles}
              onChange={(patch) => update(index, patch)}
            />
          ))}
        </div>
      )}

      <ErrorText>{error}</ErrorText>
      <footer className="row end">
        {capture.status === "failed" && (
          <Button
            variant="primary"
            busy={busy === "retry"}
            onClick={() => void run("retry", () => updateCapture(client, capture.id, { status: "queued", retry_count: 0, error: null }))}
          >
            Повторить
          </Button>
        )}
        {(capture.status === "proposed" || capture.status === "failed") && (
          <Button variant="danger" busy={busy === "discard"} onClick={() => void run("discard", () => updateCapture(client, capture.id, { status: "discarded" }))}>
            Отклонить
          </Button>
        )}
        {capture.status === "proposed" && drafts && (
          <>
            <Button busy={busy === "promote"} disabled={busy !== null} onClick={() => void accept(true)}>
              Принять и на доску
            </Button>
            <Button variant="primary" busy={busy === "accept"} disabled={busy !== null} onClick={() => void accept(false)}>
              Принять
            </Button>
          </>
        )}
      </footer>
    </article>
  );
}

function DraftEditor({
  draft,
  multiple,
  projects,
  addProject,
  titles,
  onChange,
}: {
  draft: ProposalDraft;
  multiple: boolean;
  projects: ProjectRow[];
  addProject: (key: string, title: string) => Promise<ProjectRow>;
  titles: Map<string, string>;
  onChange: (patch: Partial<ProposalDraft>) => void;
}) {
  const [tagText, setTagText] = useState(draft.tags.join(", "));
  const counters = draftCounters(draft);
  const problems = validateDraft(draft);
  return (
    <div className={`draft${draft.include ? "" : " excluded"}`}>
      {multiple && (
        <label className="check">
          <input type="checkbox" checked={draft.include} onChange={(e) => onChange({ include: e.target.checked })} />
          Включить
        </label>
      )}
      <div className="grid-2">
        <label className="field span-2">
          <span>Заголовок</span>
          <input className="input" value={draft.title} onChange={(e) => onChange({ title: e.target.value })} />
        </label>
        <label className="field span-2">
          <span className="row between">
            Саммари <Counter value={counters.summaryChars} max={MAX_SUMMARY_CHARS} unit="" />
          </span>
          <textarea className="input" rows={2} value={draft.summary} onChange={(e) => onChange({ summary: e.target.value })} />
        </label>
        <label className="field">
          <span>Тип</span>
          <select className="input" value={draft.type} onChange={(e) => onChange({ type: NoteTypeSchema.parse(e.target.value) })}>
            {NoteTypeSchema.options.map((type: NoteType) => (
              <option key={type} value={type}>
                {noteTypeLabel[type]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Проект</span>
          <ProjectSelect value={draft.project_key} projects={projects} onAdd={addProject} onChange={(project_key) => onChange({ project_key })} />
        </label>
        <label className="field span-2">
          <span>Теги</span>
          <input
            className="input"
            value={tagText}
            placeholder="через запятую"
            onChange={(e) => {
              setTagText(e.target.value);
              onChange({ tags: parseTags(e.target.value) });
            }}
          />
        </label>
        <label className="field span-2">
          <span className="row between">
            Текст (Markdown) <Counter value={counters.bodyBytes} max={MAX_NOTE_BYTES} unit=" Б" />
          </span>
          <textarea className="input mono" rows={6} value={draft.body_md} onChange={(e) => onChange({ body_md: e.target.value })} />
        </label>
      </div>
      {draft.links.length > 0 && (
        <div className="links">
          <span className="muted small">Связи</span>
          {draft.links.map((link, i) => (
            <label key={`${link.note_id}:${link.kind}`} className="check">
              <input
                type="checkbox"
                checked={link.enabled}
                onChange={(e) => onChange({ links: draft.links.map((l, j) => (j === i ? { ...l, enabled: e.target.checked } : l)) })}
              />
              <span>
                {link.kind} → {titles.get(link.note_id) ?? link.note_id.slice(0, 8)}
                {link.reason && <span className="muted"> — {link.reason}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
      {draft.include && problems.length > 0 && <ErrorText>{problems.join("; ")}</ErrorText>}
    </div>
  );
}
