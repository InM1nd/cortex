import { projectDisplayName } from "@cortex/core";
import { useState } from "react";
import { projectColor } from "../labels.ts";
import { Dropdown, type DropdownOption } from "./Dropdown.tsx";
import type { ProjectRow } from "../lib/notes.ts";
import { Button, ErrorText, Modal } from "./ui.tsx";

const NONE = "__none__";

export function ProjectSelect({
  value,
  projects,
  onChange,
  onAdd,
  allowNone = true,
  className = "input",
}: {
  value: string | null;
  projects: readonly ProjectRow[];
  onChange: (key: string | null) => void;
  onAdd: (key: string, title: string) => Promise<ProjectRow>;
  allowNone?: boolean;
  className?: string;
}) {
  const [adding, setAdding] = useState(false);
  const known = value === null || projects.some((p) => p.key === value);
  return (
    <>
      <Dropdown
        className={className}
        value={value ?? NONE}
        options={[
          ...(allowNone ? [{ value: NONE, label: "No project", dot: projectColor(null) }] : []),
          ...(!known && value !== null ? [{ value, label: projectDisplayName(value), dot: projectColor(value) }] : []),
          ...projects.map((project): DropdownOption<string> => ({ value: project.key, label: projectDisplayName(project.key, project.title), dot: projectColor(project.key) })),
        ]}
        onChange={(next) => onChange(next === NONE ? null : next)}
        footer={{ label: "Add project…", onSelect: () => setAdding(true) }}
      />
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

export function AddProjectModal({
  initial,
  onClose,
  onAdd,
}: {
  /** Prefilled values, e.g. a project triage suggested. */
  initial?: { key: string; title: string };
  onClose: () => void;
  onAdd: (key: string, title: string) => Promise<void>;
}) {
  const [key, setKey] = useState(initial?.key ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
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
    <Modal title="New Project" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Key (owner/repo or name)</span>
          <input className="input" autoFocus value={key} onChange={(e) => setKey(e.target.value)} placeholder="inm1nd/cortex" />
        </label>
        <label className="field">
          <span>Name</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Cortex" />
        </label>
        <ErrorText>{error}</ErrorText>
        <div className="row end">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" busy={busy} disabled={!key.trim()}>
            Add Project
          </Button>
        </div>
      </form>
    </Modal>
  );
}
