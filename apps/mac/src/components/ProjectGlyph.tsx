import { projectColor, projectIcon } from "../labels.ts";
import { Icon, PROJECT_ICONS, type ProjectIconName } from "./icons.tsx";

const isLineIcon = (name: string): name is ProjectIconName => (PROJECT_ICONS as readonly string[]).includes(name);

/** A project's mark: its line icon or emoji if one is picked, else its color dot. */
export function ProjectGlyph({ projectKey, icon = projectIcon(projectKey), color = projectColor(projectKey) }: { projectKey: string | null; icon?: string | undefined; color?: string }) {
  if (icon?.startsWith("i:")) {
    const name = icon.slice(2);
    if (isLineIcon(name)) return <Icon name={name} className="project-line" style={{ color }} />;
  }
  if (icon) return <span className="project-emoji">{icon}</span>;
  return <span className="dot" style={{ background: color }} />;
}

/** Glyph on a soft tile tinted with the project color. */
export function ProjectTile({ projectKey, icon, color = projectColor(projectKey), large }: { projectKey: string | null; icon?: string | undefined; color?: string; large?: boolean }) {
  return (
    <span className={`project-tile${large ? " project-tile-lg" : ""}`} style={{ background: color.replace(")", " / 0.2)") }}>
      <ProjectGlyph projectKey={projectKey} icon={icon ?? projectIcon(projectKey)} color={color} />
    </span>
  );
}
