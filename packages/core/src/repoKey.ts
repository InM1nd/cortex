import { SHARED_PROJECT_KEY } from "./constants.ts";

const URL_SCHEME = /^(?:ssh|git|https?|git\+ssh):\/\//i;
// `[user@]host:path`; a single-letter host is a Windows drive, not an SCP host.
const SCP_REMOTE = /^(?:[^@/\\:\s]+@)?([^@/\\:\s]{2,}):\/?([^\s]+)$/;

function cleanRepoPath(path: string): string | null {
  const segments = path
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .split("/")
    .filter((segment) => segment.length > 0);
  if (segments.length < 2) return null;
  return segments.map((segment) => decodeSafely(segment).toLowerCase()).join("/");
}

function decodeSafely(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * `host/owner/repo` in lower case, the same key for SSH, SCP-style and HTTPS spellings of one
 * remote, without user, port, `.git` suffix or trailing slash. Null when no host is named.
 */
export function normalizeRepoKey(remoteUrl: string): string | null {
  const value = remoteUrl.trim();
  if (value.length === 0) return null;

  if (URL_SCHEME.test(value)) {
    let url: URL;
    try {
      url = new URL(value.replace(/^git\+ssh:/i, "ssh:"));
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    const path = cleanRepoPath(url.pathname);
    return host && path ? `${host}/${path}` : null;
  }

  const scp = SCP_REMOTE.exec(value);
  if (!scp?.[1] || !scp[2]) return null;
  const path = cleanRepoPath(scp[2]);
  return path ? `${scp[1].toLowerCase()}/${path}` : null;
}

export interface RepoIdentityInput {
  upstreamUrl?: string | null | undefined;
  originUrl?: string | null | undefined;
  dirname: string;
}

export interface RepoIdentity {
  key: string;
  aliases: string[];
}

/** Mirrors Tandem's repository identity: upstream wins over origin so forks share a key. */
export function resolveRepoIdentity(input: RepoIdentityInput): RepoIdentity {
  const upstream = input.upstreamUrl ? normalizeRepoKey(input.upstreamUrl) : null;
  const origin = input.originUrl ? normalizeRepoKey(input.originUrl) : null;
  const aliases = [...new Set([upstream, origin].filter((key): key is string => key !== null))];
  const key = upstream ?? origin ?? `local:${localName(input.dirname)}`;
  return { key, aliases };
}

// Only the last path segment, so keys never leak a machine's absolute paths.
function localName(dirname: string): string {
  const segments = dirname.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return slugify(segments.at(-1) ?? "");
}

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
  х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu",
  я: "ya", і: "i", ї: "yi", є: "ye", ґ: "g", ў: "u",
};

export const SLUG_MAX_LENGTH = 80;
export const SLUG_FALLBACK = "untitled";

export function slugify(text: string): string {
  const transliterated = Array.from(text.toLowerCase(), (char) => CYRILLIC[char] ?? char).join("");
  const slug = transliterated
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['\u2019\u02bc`"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : SLUG_FALLBACK;
}

/**
 * Name to show for a project: "Shared" for `_shared`, "No project" for null, the user's title when it is a
 * real name (not the key, no "/"), otherwise the repo name (last key segment). Harvest leaves titles empty
 * or equal to the key, which would print "github.com/owner/repo" everywhere.
 */
export function projectDisplayName(key: string | null, title?: string | null): string {
  if (key === null) return "No project";
  if (key === SHARED_PROJECT_KEY) return "Shared";
  const clean = title?.trim();
  if (clean && clean !== key && !clean.includes("/")) return clean;
  return key.replace(/\/+$/, "").split("/").pop() || key;
}

export interface ProjectIdentity {
  key: string;
  title: string;
  aliases: readonly string[];
}

/** Last segment of `host/owner/repo` or `local:name`, lower case. */
function repoName(key: string): string {
  return key.split(/[/:]/).filter(Boolean).at(-1)?.toLowerCase() ?? "";
}

/**
 * The existing project a proposed new one really means: exact key or alias first, then the repo name or
 * title ignoring case. Null when nothing or more than one project fits, so a guess never picks for the user.
 */
export function findProposedProject<T extends ProjectIdentity>(
  proposed: { key: string; title: string },
  projects: readonly T[],
): T | null {
  const exact = projects.find((project) => project.key === proposed.key) ??
    projects.find((project) => project.aliases.includes(proposed.key));
  if (exact) return exact;
  const names = new Set([proposed.key.toLowerCase(), proposed.title.trim().toLowerCase()]);
  const matches = projects.filter((project) =>
    [project.title.trim().toLowerCase(), ...[project.key, ...project.aliases].map(repoName)].some((name) => names.has(name))
  );
  return matches.length === 1 ? matches[0]! : null;
}
