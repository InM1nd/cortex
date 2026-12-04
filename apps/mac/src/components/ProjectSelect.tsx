import { useState } from "react";
import { projectLabel } from "../labels.ts";
import type { ProjectRow } from "../lib/notes.ts";
import { Button, ErrorText, Modal } from "./ui.tsx";

const ADD = "__add__";
const NONE = "__none__";

export function ProjectSelect({
  value,
  projects,
  onChange,
  onAdd,
  allowNone = true,
}: {
  value: string | null;
  projects: readonly ProjectRow[];
  onChange: (key: string | null) => void;
  onAdd: (key: string, title: string) => Promise<ProjectRow>;
  allowNone?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const known = value === null || projects.some((p) => p.key === value);
  return (
    <>
      <select
        className="input"
        value={value ?? NONE}
        onChange={(event) => {
          const next = event.target.value;
          if (next === ADD) setAdding(true);
          else onChange(next === NONE ? null : next);
        }}
      >
        {allowNone && <option value={NONE}>Без проекта</option>}
        {!known && value !== null && <option value={value}>{projectLabel(value)}</option>}
        {projects.map((project) => (
          <option key={project.key} value={project.key}>
            {projectLabel(project.key)}
          </option>
        ))}
        <option value={ADD}>+ Добавить проект</option>
      </select>
      {adding && (
        <AddProjectModal
          onClose={() => setAdding(false)}
          onAdd={async (key, title) => {
            const created = await onAdd(key, title);
            onChange(created.key);
            setAdding(false);
          }}
        />
      )}
    </>
  );
}

export function AddProjectModal({ onClose, onAdd }: { onClose: () => void; onAdd: (key: string, title: string) => Promise<void> }) {
  const [key, setKey] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAdd(key, title);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Новый проект" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Ключ (owner/repo или имя)</span>
          <input className="input" autoFocus value={key} onChange={(e) => setKey(e.target.value)} placeholder="inm1nd/cortex" />
        </label>
        <label className="field">
          <span>Название</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Cortex" />
        </label>
        <ErrorText>{error}</ErrorText>
        <div className="row end">
          <Button onClick={onClose}>Отмена</Button>
          <Button variant="primary" type="submit" busy={busy} disabled={!key.trim()}>
            Добавить
          </Button>
        </div>
      </form>
    </Modal>
  );
}
