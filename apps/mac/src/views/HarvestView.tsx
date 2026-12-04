import { useCallback, useEffect, useState } from "react";
import { Markdown } from "../components/Markdown.tsx";
import { Badge, Button, Empty, ErrorText } from "../components/ui.tsx";
import { noteTypeLabel, projectLabel } from "../labels.ts";
import { batchPayload, formatSource, groupHarvestDrafts, type HarvestDecision, type HarvestDraft, type HarvestGroup } from "../lib/harvest.ts";
import { applyBatchStatus, fetchHarvestDrafts } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { confirmAction } from "../lib/tauriBridge.ts";
import { useClient } from "../state/app.tsx";
import { navigate, noteHref } from "../state/route.ts";
import { useWorkspace } from "../state/workspace.tsx";

export function HarvestView() {
  const client = useClient();
  const { notesVersion, reload } = useWorkspace();
  const [drafts, setDrafts] = useState<HarvestDraft[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDrafts(await fetchHarvestDrafts(client));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load, notesVersion]);

  const decide = async (key: string, notes: readonly HarvestDraft[], decision: HarvestDecision, confirmText?: string) => {
    const payload = batchPayload(notes, decision);
    if (!payload) return;
    if (confirmText && !(await confirmAction(confirmText, decision === "accept" ? "Принять" : "Отклонить"))) return;
    setBusy(key);
    setError(null);
    try {
      await applyBatchStatus(client, payload);
      // Optimistic: drop them now; realtime reload confirms.
      const ids = new Set(payload.ids);
      setDrafts((list) => list?.filter((d) => !ids.has(d.id)) ?? null);
      void reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const groups = drafts ? groupHarvestDrafts(drafts) : [];
  return (
    <section className="view">
      <header className="view-head">
        <h1>Ревью Harvest</h1>
        <span className="muted">{drafts ? `${drafts.length} черновиков` : "Загрузка…"}</span>
      </header>
      <ErrorText>{error}</ErrorText>
      {drafts && drafts.length === 0 && <Empty>Нет черновиков из Harvest.</Empty>}
      <div className="stack">
        {groups.map((group) => (
          <GroupCard key={group.project_key ?? "__none__"} group={group} busy={busy} decide={decide} />
        ))}
      </div>
    </section>
  );
}

function GroupCard({
  group,
  busy,
  decide,
}: {
  group: HarvestGroup;
  busy: string | null;
  decide: (key: string, notes: readonly HarvestDraft[], decision: HarvestDecision, confirmText?: string) => Promise<void>;
}) {
  const key = `group:${group.project_key ?? ""}`;
  return (
    <article className="card">
      <header className="row between">
        <h2>
          {projectLabel(group.project_key)} <span className="muted small">· {group.notes.length} · ~{group.tokens} tok</span>
        </h2>
        <div className="row">
          <Button
            variant="danger"
            busy={busy === `${key}:reject`}
            disabled={busy !== null}
            onClick={() => void decide(`${key}:reject`, group.notes, "reject", `Отклонить все ${group.notes.length} черновиков в ${projectLabel(group.project_key)}?`)}
          >
            Отклонить все
          </Button>
          <Button variant="primary" busy={busy === `${key}:accept`} disabled={busy !== null} onClick={() => void decide(`${key}:accept`, group.notes, "accept")}>
            Принять все
          </Button>
        </div>
      </header>
      <ul className="list">
        {group.notes.map((note) => (
          <HarvestItem key={note.id} note={note} busy={busy} decide={decide} />
        ))}
      </ul>
    </article>
  );
}

function HarvestItem({
  note,
  busy,
  decide,
}: {
  note: HarvestDraft;
  busy: string | null;
  decide: (key: string, notes: readonly HarvestDraft[], decision: HarvestDecision) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const source = formatSource(note.source);
  return (
    <li className="harvest-item">
      <button type="button" className="harvest-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="caret">{open ? "▾" : "▸"}</span>
        <span className="grow">{note.title}</span>
        <Badge>{noteTypeLabel[note.type]}</Badge>
        <span className="muted small">~{note.token_estimate} tok</span>
      </button>
      {open && (
        <div className="harvest-body">
          {note.summary && <p className="muted">{note.summary}</p>}
          {source && <p className="mono small muted">{source}</p>}
          <Markdown text={note.body_md} />
          <div className="row end">
            <Button variant="danger" busy={busy === `note:${note.id}:reject`} disabled={busy !== null} onClick={() => void decide(`note:${note.id}:reject`, [note], "reject")}>
              Отклонить
            </Button>
            <Button onClick={() => navigate(noteHref(note.id))}>Редактировать</Button>
            <Button variant="primary" busy={busy === `note:${note.id}:accept`} disabled={busy !== null} onClick={() => void decide(`note:${note.id}:accept`, [note], "accept")}>
              Принять
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
