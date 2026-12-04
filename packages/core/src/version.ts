/**
 * Compares dotted release versions (`1.2.10` > `1.2.9`). A leading `v` is ignored; a pre-release
 * (`1.2.0-beta.1`) sorts before its release. Returns -1, 0 or 1; NaN for unparseable input.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return Number.NaN;
  for (let i = 0; i < 3; i++) {
    const diff = (pa.core[i] ?? 0) - (pb.core[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

/** True only when `candidate` parses and is strictly newer than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) === 1;
}

function parseVersion(input: string): { core: number[]; pre: string | null } | null {
  const match = /^v?(\d{1,6})(?:\.(\d{1,6}))?(?:\.(\d{1,6}))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(input.trim());
  if (!match) return null;
  return { core: [match[1], match[2], match[3]].map((part) => Number(part ?? 0)), pre: match[4] ?? null };
}
