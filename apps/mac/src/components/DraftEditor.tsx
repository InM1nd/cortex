import { MAX_NOTE_BYTES, MAX_SUMMARY_CHARS, NoteTypeSchema, type NoteType } from "@cortex/core";
import { useState } from "react";
import { linkKindLabel, noteTypeLabel } from "../labels.ts";
import { draftCounters, parseTags, validateDraft, type ProposalDraft } from "../lib/accept.ts";
import type { ProjectRow } from "../lib/notes.ts";
import { Dropdown } from "./Dropdown.tsx";
import { ProjectSelect } from "./ProjectSelect.tsx";
import { Counter, ErrorText } from "./ui.tsx";

/** Full edit form for one suggested note; Review opens it only on Edit. */
export function DraftEditor({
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
          Include
        </label>
      )}
      <div className="grid-2">
        <label className="field span-2">
          <span>Title</span>
          <input className="input" value={draft.title} onChange={(e) => onChange({ title: e.target.value })} />
        </label>
        <label className="field span-2">
          <span className="row between">
            Summary <Counter value={counters.summaryChars} max={MAX_SUMMARY_CHARS} unit="" />
          </span>
          <textarea className="input" rows={2} value={draft.summary} onChange={(e) => onChange({ summary: e.target.value })} />
        </label>
        <label className="field">
          <span>Type</span>
          <Dropdown
            className="input"
            value={draft.type}
            options={NoteTypeSchema.options.map((type: NoteType) => ({ value: type, label: noteTypeLabel[type] }))}
            onChange={(type) => onChange({ type })}
          />
        </label>
        <label className="field">
          <span>Project</span>
          <ProjectSelect value={draft.project_key} projects={projects} onAdd={addProject} onChange={(project_key) => onChange({ project_key, new_project: null })} />
        </label>
        <label className="field span-2">
          <span>Tags</span>
          <input
            className="input"
            value={tagText}
            placeholder="Comma-separated"
            onChange={(e) => {
              setTagText(e.target.value);
              onChange({ tags: parseTags(e.target.value) });
            }}
          />
        </label>
        <label className="field span-2">
          <span className="row between">
            Body (Markdown) <Counter value={counters.bodyBytes} max={MAX_NOTE_BYTES} unit=" B" />
          </span>
          <textarea className="input mono" rows={6} value={draft.body_md} onChange={(e) => onChange({ body_md: e.target.value })} />
        </label>
      </div>
      {draft.links.length > 0 && (
        <div className="links">
          <span className="muted small">Suggested links</span>
          {draft.links.map((link, i) => (
            <label key={`${link.note_id}:${link.kind}`} className="check">
              <input
                type="checkbox"
                checked={link.enabled}
                onChange={(e) => onChange({ links: draft.links.map((l, j) => (j === i ? { ...l, enabled: e.target.checked } : l)) })}
              />
              <span>
                {linkKindLabel(link.kind)} → {titles.get(link.note_id) ?? link.note_id.slice(0, 8)}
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
