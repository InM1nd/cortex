import { SHARED_PROJECT_KEY } from "./constants.ts";

/** Quote and list markers may precede a fence; indentation is ignored, so fences inside lists count. */
const FENCE = /^(?:\s|>|[-*+]\s|\d+[.)]\s)*(`{3,}|~{3,})(.*)$/;
/** Slugs never contain whitespace, which also keeps an unfenced bash `[[ -f foo ]]` out. */
const WIKILINK = /\[\[[ \t]*([^[\]|\s`]+)[ \t]*(?:\|[^[\]\n]*)?\]\]/g;

/** Paragraphs outside fenced code blocks. An unclosed fence runs to the end, as in CommonMark. */
function proseParagraphs(body: string): string[] {
  const paragraphs: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (current.length > 0) paragraphs.push(current.join("\n"));
    current = [];
  };
  for (const line of body.split(/\r?\n/)) {
    const match = FENCE.exec(line);
    const marker = match?.[1] ?? "";
    const info = match?.[2] ?? "";
    if (fence !== null) {
      // The closer uses the same character, is at least as long, and carries no info string.
      if (marker.startsWith(fence) && info.trim() === "") fence = null;
    } else if (marker && !(marker.startsWith("`") && info.includes("`"))) {
      flush();
      fence = marker;
    } else if (line.trim() === "") {
      flush();
    } else {
      current.push(line);
    }
  }
  flush();
  return paragraphs;
}

/** Replaces code spans (a backtick run up to the next run of the same length) with one backtick. */
function stripCodeSpans(text: string): string {
  const runs = [...text.matchAll(/`+/g)];
  let out = "";
  let position = 0;
  for (let i = 0; i < runs.length; i++) {
    const open = runs[i];
    const close = runs.findIndex((run, j) => j > i && run[0].length === open?.[0].length);
    const end = runs[close];
    if (!open || !end) continue;
    out += `${text.slice(position, open.index)}\``;
    position = end.index + end[0].length;
    i = close;
  }
  return out + text.slice(position);
}

/** Unique slugs referenced as `[[slug]]` or `[[slug|label]]` in prose, in order; code is ignored. */
export function extractWikilinks(body: string): string[] {
  const slugs = new Set<string>();
  for (const paragraph of proseParagraphs(body)) {
    for (const match of stripCodeSpans(paragraph).matchAll(WIKILINK)) {
      if (match[1]) slugs.add(match[1]);
    }
  }
  return [...slugs];
}

export interface WikilinkCandidate {
  id: string;
  slug: string;
  project_key: string | null;
}

/**
 * The same slug may exist in several projects: the note's own project wins, then `_shared`, then
 * another project if it is the only one. An ambiguous slug stays unresolved instead of being guessed.
 */
export function resolveWikilinkSlugs<T extends WikilinkCandidate>(
  slugs: readonly string[],
  candidates: readonly T[],
  projectKey: string | null,
  selfId?: string | null,
): { resolved: T[]; unresolved: string[] } {
  const resolved: T[] = [];
  const unresolved: string[] = [];
  for (const slug of slugs) {
    const matches = candidates.filter((c) => c.slug === slug && c.id !== selfId);
    const pick =
      matches.find((c) => c.project_key === projectKey) ??
      matches.find((c) => c.project_key === SHARED_PROJECT_KEY) ??
      (matches.length === 1 ? matches[0] : undefined);
    if (pick) resolved.push(pick);
    else unresolved.push(slug);
  }
  return { resolved, unresolved };
}
