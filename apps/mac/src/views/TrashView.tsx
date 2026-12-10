import { TRASH_RETENTION_DAYS, trashDaysLeft } from "@cortex/core";
import { useState } from "react";
import { Icon } from "../components/icons.tsx";
import { Button, ErrorText, Modal } from "../components/ui.tsx";
import { noteTypeLabel, plural, projectColor } from "../labels.ts";
import { deleteNotesForever, type TrashRow } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { useClient } from "../state/app.tsx";
import { useWorkspace } from "../state/workspace.tsx";

/** `#/trash`: trashed notes, newest first. Restore, or delete for good (the server purges after 30 days anyway). */
export function TrashView() {
  const client = useClient();
  const { trash, projectName, setNoteTrashed, reload } = useWorkspace();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Notes waiting for confirmation: one ("Delete forever") or the whole list ("Empty trash").
  const [confirm, setConfirm] = useState<{ rows: TrashRow[]; all: boolean } | null>(null);

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const deleteForever = (rows: TrashRow[]) => {
    setConfirm(null);
    void run("delete", () => deleteNotesForever(client, rows.map((n) => n.id)));
  };

  return (
    <section className="trash">
      <header className="view-head" data-tauri-drag-region>
        <h1>Trash</h1>
        <span className="projects-count">{trash.length}</span>
        <span className="grow" data-tauri-drag-region />
        <Button variant="danger" disabled={trash.length === 0 || busy !== null} onClick={() => setConfirm({ rows: trash, all: true })}>
          <Icon name="trash" /> Empty trash
        </Button>
      </header>
      <div className="trash-scroll">
        <ErrorText>{error}</ErrorText>
        <p className="muted trash-hint">Notes in Trash are deleted for good after {TRASH_RETENTION_DAYS} days.</p>
        {trash.length === 0 && <p className="muted projects-empty">Trash is empty.</p>}
        <ul className="trash-list">
          {trash.map((note) => {
            const days = note.deleted_at ? trashDaysLeft(note.deleted_at) : TRASH_RETENTION_DAYS;
            return (
              <li key={note.id} className="trash-row">
                <div className="trash-main">
                  <b className="truncate">{note.title || "Untitled"}</b>
                  <small className="truncate">
                    <span className="dot" style={{ background: projectColor(note.project_key) }} />
                    {projectName(note.project_key)} · {noteTypeLabel[note.type]}
                    {note.status === "archived" && " · archived"}
                  </small>
                </div>
                <span className="trash-days">{days === 0 ? "Deletes today" : `Deletes in ${plural(days, "day")}`}</span>
                <Button busy={busy === note.id} disabled={busy !== null} onClick={() => void run(note.id, () => setNoteTrashed(note.id, false))}>
                  Restore
                </Button>
                <Button variant="danger" disabled={busy !== null} onClick={() => setConfirm({ rows: [note], all: false })}>
                  Delete forever
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
      {confirm && (
        <Modal title={confirm.all ? "Empty trash?" : "Delete forever?"} onClose={() => setConfirm(null)}>
          <div className="stack">
            <p>
              {confirm.all
                ? `${plural(confirm.rows.length, "note")} and their files will be deleted. This can’t be undone.`
                : `“${confirm.rows[0]?.title || "Untitled"}” and its files will be deleted. This can’t be undone.`}
            </p>
            <div className="row end">
              <Button onClick={() => setConfirm(null)}>Cancel</Button>
              <Button variant="danger" autoFocus onClick={() => deleteForever(confirm.rows)}>
                Delete forever
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
