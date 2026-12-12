import { useMemo, useState } from "react";
import { Icon } from "../components/icons.tsx";
import { ProjectTile } from "../components/ProjectGlyph.tsx";
import { ProjectEditor } from "../components/ProjectEditor.tsx";
import { AddProjectModal } from "../components/ProjectSelect.tsx";
import { plural, timeAgo } from "../labels.ts";
import { rankProjects } from "../lib/projectActivity.ts";
import { navigate, noteHref, projectHref } from "../state/route.ts";
import { useWorkspace } from "../state/workspace.tsx";

/** Every project as a card, freshest first: the overflow of the sidebar's top 10. */
export function ProjectsView() {
  const { projects, projectName, index } = useWorkspace();
  const ranked = useMemo(() => rankProjects(projects, index, projectName), [projects, index, projectName]);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const q = query.trim().toLowerCase();
  const shown = q ? ranked.filter(({ project }) => [projectName(project.key), project.key, project.summary ?? "", ...project.aliases].some((s) => s.toLowerCase().includes(q))) : ranked;

  return (
    <section className="projects">
      <header className="view-head" data-tauri-drag-region>
        <h1>Projects</h1>
        <span className="projects-count">{ranked.length}</span>
        <span className="grow" data-tauri-drag-region />
        <input className="input projects-filter" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter projects" aria-label="Filter projects" />
        <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
          <Icon name="plus" /> New project
        </button>
      </header>
      <div className="projects-scroll">
        {shown.length === 0 && <p className="muted projects-empty">{q ? `No project matches “${query.trim()}”.` : "No projects yet."}</p>}
        <div className="projects-grid">
          {shown.map(({ project, notes, lastActive, recent }) => {
            const name = projectName(project.key);
            return (
              <article key={project.key} className="project-card">
                {/* The whole card opens the project; the inner links and the edit button sit above this one. */}
                <a className="project-card-hit" href={projectHref(project.key)} aria-label={`Open ${name}`} />
                <div className="project-card-head">
                  <ProjectTile projectKey={project.key} />
                  <div className="project-card-name">
                    <b className="truncate">{name}</b>
                    {name !== project.key && <small className="truncate">{project.key}</small>}
                  </div>
                  <button type="button" className="icon-btn project-card-edit" title={`Edit ${name}`} aria-label={`Edit ${name}`} onClick={() => setEditing(project.key)}>
                    <Icon name="more" />
                  </button>
                </div>
                {project.summary && <p className="project-card-summary">{project.summary}</p>}
                {recent.length > 0 ? (
                  <ul className="project-card-recent">
                    {recent.map((note) => (
                      <li key={note.id}>
                        <a href={noteHref(note.id)} className="truncate">
                          {note.title || "Untitled"}
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : (
                  !project.summary && <p className="project-card-summary faint">No notes yet</p>
                )}
                {project.stack.length > 0 && (
                  <div className="project-card-stack">
                    {project.stack.slice(0, 4).map((tech) => (
                      <span key={tech}>{tech}</span>
                    ))}
                  </div>
                )}
                <footer className="project-card-foot">
                  {plural(notes, "note")}
                  {lastActive && <> · {timeAgo(lastActive)}</>}
                </footer>
              </article>
            );
          })}
        </div>
      </div>
      {editing && <ProjectEditor projectKey={editing} onClose={() => setEditing(null)} />}
      {adding && <NewProjectModal onClose={() => setAdding(false)} />}
    </section>
  );
}

/** New-project dialog that opens the new project's notes (sidebar "+" and the Projects page). */
export function NewProjectModal({ onClose }: { onClose: () => void }) {
  const { addProject } = useWorkspace();
  return (
    <AddProjectModal
      onClose={onClose}
      onAdd={async (key, title) => {
        const created = await addProject(key, title);
        onClose();
        navigate(projectHref(created.key));
      }}
    />
  );
}
