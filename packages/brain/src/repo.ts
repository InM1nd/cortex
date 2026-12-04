import { execFileSync } from "node:child_process";
import { basename, resolve } from "node:path";
import { resolveRepoIdentity, type RepoIdentity } from "@cortex/core";

export interface RepoInfo extends RepoIdentity {
  root: string;
}

/** stdout of `git <args>` in `cwd`, or null when git fails (not a repo, no such remote, no git). */
export function git(args: readonly string[], cwd: string): string | null {
  try {
    const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.trim();
  } catch {
    return null;
  }
}

/** Null outside a git work tree. */
export function detectRepo(cwd: string): RepoInfo | null {
  const root = git(["rev-parse", "--show-toplevel"], resolve(cwd));
  if (!root) return null;
  const identity = resolveRepoIdentity({
    upstreamUrl: git(["remote", "get-url", "upstream"], root),
    originUrl: git(["remote", "get-url", "origin"], root),
    dirname: root,
  });
  return { root, ...identity };
}

export interface ProjectRef {
  key: string;
  aliases: string[];
}

/** Every key the repo may be stored under: its own key plus upstream/origin aliases. */
export function repoKeys(repo: RepoIdentity): string[] {
  return [...new Set([repo.key, ...repo.aliases])];
}

export function matchProject<P extends ProjectRef>(projects: readonly P[], repo: RepoIdentity): P | null {
  const keys = repoKeys(repo);
  return (
    projects.find((p) => p.key === repo.key) ??
    projects.find((p) => keys.includes(p.key) || p.aliases.some((alias) => keys.includes(alias))) ??
    null
  );
}

export interface ProjectStore {
  listProjects(): Promise<ProjectRef[]>;
  /** Insert unless the key exists. */
  insertProject(project: { key: string; aliases: string[]; title: string }): Promise<void>;
}

const registered = new Map<string, Promise<string | null>>();

/**
 * Project key for the repo at `cwd`, registering the project on first use. Memoized per process,
 * so tool calls hit the database once per repo. Null outside a git repo.
 */
export function ensureProjectRegistered(store: ProjectStore, cwd: string): Promise<string | null> {
  const repo = detectRepo(cwd);
  if (!repo) return Promise.resolve(null);
  let pending = registered.get(repo.root);
  if (!pending) {
    pending = (async () => {
      const existing = matchProject(await store.listProjects(), repo);
      if (existing) return existing.key;
      await store.insertProject({ key: repo.key, aliases: repo.aliases, title: basename(repo.root) });
      return repo.key;
    })();
    // A failed lookup is retried on the next call instead of being cached.
    pending.catch(() => registered.delete(repo.root));
    registered.set(repo.root, pending);
  }
  return pending;
}

/** Test hook. */
export function resetProjectRegistry(): void {
  registered.clear();
}
