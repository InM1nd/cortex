import { useState } from "react";
import { parseTags } from "../lib/accept.ts";

/** Tags as removable chips; Enter, comma or Tab adds what you typed, Backspace on empty removes the last. */
export function TagInput({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const next = parseTags(draft).filter((t) => !tags.includes(t));
    if (next.length > 0) onChange([...tags, ...next]);
    setDraft("");
  };
  return (
    <div className="tag-input">
      {tags.map((tag) => (
        <span key={tag} className="tag-chip">
          #{tag}
          <button type="button" aria-label={`Remove ${tag}`} onClick={() => onChange(tags.filter((t) => t !== tag))}>
            ×
          </button>
        </span>
      ))}
      <input
        value={draft}
        placeholder={tags.length === 0 ? "Add a tag" : "+"}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === "," || e.key === "Tab") && draft.trim()) {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !draft && tags.length > 0) onChange(tags.slice(0, -1));
        }}
      />
    </div>
  );
}
