import { useState } from "react";
import { PROJECT_HUES, projectColor } from "../labels.ts";
import { errorMessage } from "../lib/outbox.ts";
import { projectStyles, setProjectStyle } from "../lib/projectStyle.ts";
import { useWorkspace } from "../state/workspace.tsx";
import { Icon, PROJECT_ICONS } from "./icons.tsx";
import { ProjectTile } from "./ProjectGlyph.tsx";
import { Button, ErrorText, Modal } from "./ui.tsx";

const EMOJI = ["📁", "💼", "🧠", "💡", "🛠️", "🚀", "📝", "📚", "🎯", "🧪", "🎨", "📱", "💻", "🌐", "🔒", "⚙️", "📈", "🗂️", "🏠", "✈️", "🎵", "❤️", "⭐", "🔥"];

/** Rename a project (synced) and pick its icon and color (this Mac). */
export function ProjectEditor({ projectKey, onClose }: { projectKey: string; onClose: () => void }) {
  const { projects, projectName, renameProject } = useWorkspace();
  const project = projects.find((p) => p.key === projectKey);
  const saved = projectStyles()[projectKey] ?? {};
  const shownName = projectName(projectKey);
  const [title, setTitle] = useState(shownName);
  const [icon, setIcon] = useState(saved.icon ?? "");
  const [kind, setKind] = useState<"dot" | "line" | "emoji">(!saved.icon ? "dot" : saved.icon.startsWith("i:") ? "line" : "emoji");
  const [hue, setHue] = useState<number | undefined>(saved.hue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Compare with the shown name: saving only an icon must not rename "github.com/x/y" behind the user's back.
      if (project && title.trim() !== shownName) await renameProject(projectKey, title);
      setProjectStyle(projectKey, { ...(icon.trim() ? { icon: icon.trim() } : {}), ...(hue !== undefined ? { hue } : {}) });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const preview = hue !== undefined ? `oklch(0.72 0.13 ${hue})` : projectColor(projectKey);
  return (
    <Modal title="Edit project" onClose={onClose}>
      <form
        className="stack project-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="project-editor-head">
          <ProjectTile projectKey={projectKey} icon={icon} color={preview} large />
          <label className="field grow">
            <span>Name</span>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          </label>
        </div>
        <small className="muted">
          Key <code>{projectKey}</code> stays the same. Icon and color are saved on this Mac.
        </small>
        <div className="field">
          <span>Mark</span>
          <div className="segmented">
            {(["dot", "line", "emoji"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={kind === value ? "active" : ""}
                onClick={() => {
                  setKind(value);
                  if (value === "dot") setIcon("");
                  else if (value === "line" && !icon.startsWith("i:")) setIcon("i:folder");
                  else if (value === "emoji" && (icon === "" || icon.startsWith("i:"))) setIcon(EMOJI[0]!);
                }}
              >
                {value === "dot" ? "Color dot" : value === "line" ? "Icon" : "Emoji"}
              </button>
            ))}
          </div>
          {kind === "line" && (
            <div className="emoji-grid">
              {PROJECT_ICONS.map((name) => (
                <button key={name} type="button" className={`emoji-option${icon === `i:${name}` ? " on" : ""}`} onClick={() => setIcon(`i:${name}`)} aria-label={name} title={name}>
                  <Icon name={name} style={{ color: preview }} />
                </button>
              ))}
            </div>
          )}
          {kind === "emoji" && (
            <div className="emoji-grid">
              {EMOJI.map((e) => (
                <button key={e} type="button" className={`emoji-option${icon === e ? " on" : ""}`} onClick={() => setIcon(e)}>
                  {e}
                </button>
              ))}
              <input className="input emoji-custom" value={EMOJI.includes(icon) ? "" : icon} onChange={(e) => setIcon([...e.target.value].slice(0, 2).join(""))} placeholder="Any emoji" aria-label="Custom emoji" />
            </div>
          )}
        </div>
        <div className="field">
          <span>Color</span>
          <div className="swatches">
            <button type="button" className={`swatch swatch-auto${hue === undefined ? " on" : ""}`} onClick={() => setHue(undefined)} title="Automatic">
              A
            </button>
            {PROJECT_HUES.map((h) => (
              <button key={h} type="button" className={`swatch${hue === h ? " on" : ""}`} style={{ background: `oklch(0.72 0.13 ${h})` }} onClick={() => setHue(h)} aria-label={`Hue ${h}`} />
            ))}
          </div>
        </div>
        {error && <ErrorText>{error}</ErrorText>}
        <div className="row end">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
