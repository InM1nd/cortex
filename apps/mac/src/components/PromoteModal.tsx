import { useEffect, useState } from "react";
import { formatDate } from "../labels.ts";
import { createPromotion, loadPromotionTargets, type NoteRow } from "../lib/notes.ts";
import { isEnvironmentOffline, type PromotionTargets } from "../lib/promotion.ts";
import type { CortexClient } from "../lib/supabase.ts";
import { useWorkspace } from "../state/workspace.tsx";
import { Button, ErrorText, Modal } from "./ui.tsx";

/** "Send to Board": only Tandem environments whose connector reported this project's repo. */
export function PromoteModal({
  client,
  note,
  onClose,
  onDone,
}: {
  client: CortexClient;
  note: Pick<NoteRow, "id" | "project_key" | "title">;
  onClose: () => void;
  onDone: () => void;
}) {
  const { projectName } = useWorkspace();
  const [targets, setTargets] = useState<PromotionTargets | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadPromotionTargets(client, note.project_key).then(setTargets, (e: unknown) => setError(String(e)));
  }, [client, note.project_key]);

  const send = async (environmentKey: string) => {
    setBusy(environmentKey);
    setError(null);
    try {
      await createPromotion(client, note, environmentKey);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  };

  return (
    <Modal title={`Send to Board: ${note.title}`} onClose={onClose}>
      {targets === null && !error && <p className="muted">Loading…</p>}
      {targets?.kind === "no-project" && <p className="muted">This note has no project with a repository, so there is no board to send it to.</p>}
      {targets?.kind === "not-synced" && (
        <p className="muted">
          No Tandem environment has reported the {projectName(note.project_key)} repository yet. Open the project in Tandem, then try again.
        </p>
      )}
      {targets?.kind === "ok" && (
        <ul className="list">
          {targets.environments.map((env) => (
            <li key={env.environment_key} className="row between">
              <span>
                {env.label ?? env.environment_key}
                {isEnvironmentOffline(env.last_seen) ? (
                  <span className="tone-warning small"> · Offline{env.last_seen && ` · last seen ${formatDate(env.last_seen)}`}. The card is created when Tandem is back.</span>
                ) : (
                  env.last_seen && <span className="muted small"> · last seen {formatDate(env.last_seen)}</span>
                )}
              </span>
              <Button variant="primary" busy={busy === env.environment_key} disabled={busy !== null} onClick={() => void send(env.environment_key)}>
                Send
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorText>{error}</ErrorText>
    </Modal>
  );
}
