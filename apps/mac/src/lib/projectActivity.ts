import type { NoteIndexRow } from "./notes.ts";

export interface ProjectActivity<P> {
  project: P;
  /** Live (non-archived, non-done) notes in the project. */
  notes: number;
  /** Newest `updated_at` among those notes; `null` = no notes yet. */
  lastActive: string | null;
  /** Up to three newest live notes, newest first. */
  recent: Pick<NoteIndexRow, "id" | "title" | "updated_at">[];
}

type IndexRow = Pick<NoteIndexRow, "id" | "title" | "project_key" | "status" | "updated_at">;

/** Projects freshest first (newest note edit); projects without notes last, by name. */
export function rankProjects<P extends { key: string }>(projects: readonly P[], index: readonly IndexRow[], name: (key: string) => string): ProjectActivity<P>[] {
  const byProject = new Map<string, IndexRow[]>();
  for (const note of index) {
    if (note.status === "archived" || note.status === "done" || note.project_key === null) continue;
    const list = byProject.get(note.project_key);
    if (list) list.push(note);
    else byProject.set(note.project_key, [note]);
  }
  const ranked = projects.map((project) => {
    const notes = (byProject.get(project.key) ?? []).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    return { project, notes: notes.length, lastActive: notes[0]?.updated_at ?? null, recent: notes.slice(0, 3).map(({ id, title, updated_at }) => ({ id, title, updated_at })) };
  });
  return ranked.sort((a, b) => {
    if (a.lastActive !== b.lastActive) {
      if (a.lastActive === null) return 1;
      if (b.lastActive === null) return -1;
      const diff = Date.parse(b.lastActive) - Date.parse(a.lastActive);
      if (diff !== 0) return diff;
    }
    return name(a.project.key).localeCompare(name(b.project.key));
  });
}
