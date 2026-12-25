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
  /** `YYYY-MM-DD` from frontmatter `updated:` (the mirror stores the date only). */
  updated: string;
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
      updated: str(meta.updated),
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

/** Unicode words; `-`/`.` join compounds (`react-native`, `next.js`), anything else (`/`, space) splits. */
const WORD = /[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*/gu;

/** Query terms: whole words/compounds, lowercased. */
export function queryTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().match(WORD) ?? [])];
}

/** Searchable tokens of a text: every word and compound plus the parts of each compound. */
export function textTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of text.toLowerCase().match(WORD) ?? []) {
    tokens.add(word);
    for (const part of word.split(/[-.]/)) tokens.add(part);
  }
  return tokens;
}

/** The section `renderNoteFile` generates; a heading the user wrote has no `→`/`←` items under it. */
const CONNECTIONS = /\n## Connections\n\n(?:- [→←] .*(?:\n|$))+/;

/**
 * Whole-token ranking over active notes (title/tags weigh 3, summary 2, body 1), so `expo` never
 * matches `export` and `ui` never matches `build`. No prefix matching on purpose: any prefix rule
 * loose enough to help also brings `expo` → `export` back. An empty query lists newest first, as
 * online search does.
 */
export function searchMirrorNotes(notes: readonly MirrorNote[], q: OfflineQuery): MirrorNote[] {
  const terms = queryTerms(q.query);
  const scored: { note: MirrorNote; score: number }[] = [];
  for (const note of notes) {
    if (note.status !== "active") continue;
    if (q.type && note.type !== q.type) continue;
    if (q.projectKeys && !q.projectKeys.includes(note.project_key ?? "")) continue;
    let score = 0;
    if (terms.length > 0) {
      const title = textTokens(note.title);
      const tags = textTokens(note.tags.join(" "));
      const summary = textTokens(note.summary);
      // Neighbours' titles are not this note's content: a hub would match nearly every query.
      const body = textTokens(note.body.replace(CONNECTIONS, "\n"));
      for (const term of terms) {
        if (title.has(term)) score += 3;
        if (tags.has(term)) score += 3;
        if (summary.has(term)) score += 2;
        if (body.has(term)) score += 1;
      }
      if (score === 0) continue;
    }
    scored.push({ note, score });
  }
  scored.sort(
    (a, b) => b.score - a.score || b.note.updated.localeCompare(a.note.updated) || a.note.title.localeCompare(b.note.title),
  );
  return scored.slice(0, q.limit).map((s) => s.note);
}
