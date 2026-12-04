import { SHARED_PROJECT_KEY, type TablesInsert } from "@cortex/core";

export interface WikiTarget {
  id: string;
  slug: string;
  title: string;
  project_key: string | null;
}

export interface WikilinkQuery {
  /** Offset of the opening `[[`. */
  from: number;
  /** End of the replaced range; swallows an auto-closed `]]` right after the cursor. */
  to: number;
  query: string;
}

const MAX_QUERY_LENGTH = 80;

/** An unclosed `[[` before `pos` on the same line, or null when the cursor is not inside one. */
export function findWikilinkQuery(doc: string, pos: number): WikilinkQuery | null {
  const lineStart = doc.lastIndexOf("\n", pos - 1) + 1;
  const before = doc.slice(lineStart, pos);
  const open = before.lastIndexOf("[[");
  if (open < 0) return null;
  const query = before.slice(open + 2);
  if (/[[\]]/.test(query) || query.length > MAX_QUERY_LENGTH) return null;
  const to = doc.startsWith("]]", pos) ? pos + 2 : pos;
  return { from: lineStart + open, to, query };
}

function normalize(text: string): string {
  return text.toLocaleLowerCase("ru").trim();
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (const char of haystack) {
    if (char === needle[i]) i += 1;
    if (i === needle.length) return true;
  }
  return needle.length === 0;
}

/** Higher is better; null = no match. Exact > prefix > word prefix > substring > fuzzy slug. */
export function wikilinkScore(query: string, target: WikiTarget): number | null {
  const q = normalize(query);
  if (!q) return 1;
  const slug = target.slug.toLowerCase();
  const title = normalize(target.title);
  if (slug === q) return 100;
  if (title === q) return 95;
  if (slug.startsWith(q)) return 80;
  if (title.startsWith(q)) return 75;
  if (title.split(/[\s\-_/.]+/).some((word) => word.startsWith(q))) return 60;
  if (slug.includes(q)) return 50;
  if (title.includes(q)) return 45;
  // Fuzzy only from a segment start, so "tgs" finds tauri-global-shortcut but "rls" does not.
  const fuzzy = q.replace(/\s+/g, "-");
  const start = slug.split("-").findIndex((segment) => segment.startsWith(fuzzy[0] ?? ""));
  if (start >= 0 && isSubsequence(fuzzy, slug.split("-").slice(start).join("-"))) return 20;
  return null;
}

export interface RankOptions {
  /** Project of the note being edited; its notes rank first among equals. */
  project?: string | null;
  /** The note being edited, never offered as its own link. */
  excludeId?: string | null;
  limit?: number;
}

export function rankWikilinkTargets(
  query: string,
  targets: readonly WikiTarget[],
  options: RankOptions = {},
): WikiTarget[] {
  const project = options.project ?? null;
  const scored: { target: WikiTarget; score: number }[] = [];
  for (const target of targets) {
    if (target.id === options.excludeId) continue;
    const score = wikilinkScore(query, target);
    if (score === null) continue;
    const bonus = project !== null && target.project_key === project ? 5 : target.project_key === SHARED_PROJECT_KEY ? 2 : 0;
    scored.push({ target, score: score + bonus });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.target.title.length - b.target.title.length ||
      a.target.title.localeCompare(b.target.title, "ru"),
  );
  return scored.slice(0, options.limit ?? 20).map((entry) => entry.target);
}

/** Text edit for picking `target` at the current query. */
export function wikilinkEdit(query: WikilinkQuery, target: Pick<WikiTarget, "slug">): { from: number; to: number; insert: string } {
  return { from: query.from, to: query.to, insert: `[[${target.slug}]]` };
}

const WIKILINK = /\[\[([^[\]\n|]+)(?:\|[^[\]\n]*)?\]\]/g;

/** Unique slugs referenced as `[[slug]]` or `[[slug|label]]`, in order of appearance. */
export function extractWikilinks(body: string): string[] {
  const slugs = new Set<string>();
  for (const match of body.matchAll(WIKILINK)) {
    const slug = match[1]?.trim();
    if (slug) slugs.add(slug);
  }
  return [...slugs];
}

/** Same slug may exist in several projects: prefer the note's own project, then `_shared`, then any. */
export function resolveWikilinks(
  slugs: readonly string[],
  targets: readonly WikiTarget[],
  project: string | null,
  selfId: string,
): { resolved: WikiTarget[]; unresolved: string[] } {
  const resolved: WikiTarget[] = [];
  const unresolved: string[] = [];
  for (const slug of slugs) {
    const candidates = targets.filter((t) => t.slug === slug && t.id !== selfId);
    const pick =
      candidates.find((t) => t.project_key === project) ??
      candidates.find((t) => t.project_key === SHARED_PROJECT_KEY) ??
      candidates[0];
    if (pick) resolved.push(pick);
    else unresolved.push(slug);
  }
  return { resolved, unresolved };
}

/** `relates` links for wikilinks not already linked from this note. */
export function wikilinkInserts(
  noteId: string,
  resolved: readonly WikiTarget[],
  existing: readonly { from_id: string; to_id: string; kind: string }[],
): TablesInsert<"links">[] {
  const have = new Set(existing.filter((l) => l.from_id === noteId && l.kind === "relates").map((l) => l.to_id));
  const rows: TablesInsert<"links">[] = [];
  for (const target of resolved) {
    if (target.id === noteId || have.has(target.id)) continue;
    have.add(target.id);
    rows.push({ from_id: noteId, to_id: target.id, kind: "relates", created_by: "user", confirmed: true, reason: "wikilink" });
  }
  return rows;
}
