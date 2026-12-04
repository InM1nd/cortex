import { useEffect, useState } from "react";
import { projectLabel } from "../labels.ts";
import { createPromotion, loadPromotionTargets, type NoteRow } from "../lib/notes.ts";
import type { PromotionTargets } from "../lib/promotion.ts";
import type { CortexClient } from "../lib/supabase.ts";
import { Button, ErrorText, Modal } from "./ui.tsx";

/** "На доску": only Tandem environments whose connector reported this project's repo. */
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
    <Modal title={`На доску: ${note.title}`} onClose={onClose}>
      {targets === null && !error && <p className="muted">Загрузка…</p>}
      {targets?.kind === "no-project" && <p className="muted">У заметки нет проекта с репозиторием — доски для неё нет.</p>}
      {targets?.kind === "not-synced" && (
        <p className="muted">
          Ни одно окружение Tandem ещё не сообщило о репозитории {projectLabel(note.project_key)}. Откройте проект в Tandem, затем повторите.
        </p>
      )}
      {targets?.kind === "ok" && (
        <ul className="list">
          {targets.environments.map((env) => (
            <li key={env.environment_key} className="row between">
              <span>
                {env.label ?? env.environment_key}
                {env.last_seen && <span className="muted small"> · {new Date(env.last_seen).toLocaleString("ru-RU")}</span>}
              </span>
              <Button variant="primary" busy={busy === env.environment_key} disabled={busy !== null} onClick={() => void send(env.environment_key)}>
                Отправить
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorText>{error}</ErrorText>
    </Modal>
  );
}
