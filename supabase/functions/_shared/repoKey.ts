// Mirror of findProposedProject in packages/core/src/repoKey.ts. parity.test.ts keeps them in sync.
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
    [project.title.trim().toLowerCase(), ...[project.key, ...project.aliases].map(repoName)].some((name) =>
      names.has(name)
    )
  );
  return matches.length === 1 ? matches[0]! : null;
}
