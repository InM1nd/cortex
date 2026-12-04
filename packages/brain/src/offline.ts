import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { listNoteFiles, parseNoteFile, type FrontmatterValue } from "./mirror.ts";

/** A note as the local mirror knows it (frontmatter + project `_index.md` stale markers). */
export interface MirrorNote {
  id: string;
  type: string;
  project_key: string | null;
  slug: string;
  title: string;
  summary: string;
  tags: string[];
  status: string;
  stale: boolean;
  token_estimate: number;
  body: string;
}

const str = (value: FrontmatterValue | undefined) => (typeof value === "string" ? value : "");

async function staleSlugs(projectDir: string): Promise<Set<string>> {
  try {
    const index = await readFile(join(projectDir, "_index.md"), "utf8");
    return new Set([...index.matchAll(/^- ⚠ \[\[([^\]]+)\]\]/gm)].map((m) => m[1] ?? ""));
  } catch {
    return new Set();
  }
}

export async function loadMirrorNotes(dir: string): Promise<MirrorNote[]> {
  const notes: MirrorNote[] = [];
  const staleByProject = new Map<string, Set<string>>();
  for (const path of await listNoteFiles(dir)) {
    const parsed = parseNoteFile(await readFile(path, "utf8").catch(() => ""));
    const id = str(parsed?.meta.id);
    if (!parsed || !id) continue;
    const projectDir = dirname(dirname(path));
    let stale = staleByProject.get(projectDir);
    if (!stale) {
      stale = await staleSlugs(projectDir);
      staleByProject.set(projectDir, stale);
    }
    const slug = basename(path, ".md");
    const { meta } = parsed;
    notes.push({
      id,
      type: str(meta.type),
      project_key: typeof meta.project === "string" ? meta.project : null,
      slug,
      title: str(meta.title),
      summary: str(meta.summary),
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      status: str(meta.status),
      stale: stale.has(slug),
      token_estimate: typeof meta.tokens === "number" ? meta.tokens : 0,
      body: parsed.body,
    });
  }
  return notes;
}

export interface OfflineQuery {
  query: string;
  /** Null searches every project. */
  projectKeys: readonly string[] | null;
  type?: string | undefined;
  limit: number;
}

/** Term-match ranking over active notes: title/tags weigh 3, summary 2, body 1. */
export function searchMirrorNotes(notes: readonly MirrorNote[], q: OfflineQuery): MirrorNote[] {
  const terms = q.query.toLowerCase().split(/\s+/).filter((t) => t.length > 0);
  const scored: { note: MirrorNote; score: number }[] = [];
  for (const note of notes) {
    if (note.status !== "active") continue;
    if (q.type && note.type !== q.type) continue;
    if (q.projectKeys && !q.projectKeys.includes(note.project_key ?? "")) continue;
    const title = note.title.toLowerCase();
    const tags = note.tags.join(" ").toLowerCase();
    const summary = note.summary.toLowerCase();
    const body = note.body.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (title.includes(term)) score += 3;
      if (tags.includes(term)) score += 3;
      if (summary.includes(term)) score += 2;
      if (body.includes(term)) score += 1;
    }
    if (terms.length === 0 || score > 0) scored.push({ note, score });
  }
  scored.sort((a, b) => b.score - a.score || a.note.title.localeCompare(b.note.title));
  return scored.slice(0, q.limit).map((s) => s.note);
}
