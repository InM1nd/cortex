export const FUNCTION_NAMES = [
  "process-capture",
  "process-file",
  "embed",
  "search",
  "transcribe",
  "provider-keys",
] as const;
export type FunctionName = (typeof FUNCTION_NAMES)[number];

const ALLOWED = new Set<string>(FUNCTION_NAMES);

/** `/search`, `/functions/v1/search/...` -> `search`; anything outside the allowlist -> null. */
export function resolveFunctionName(pathname: string): FunctionName | null {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  const rest = segments[0] === "functions" && segments[1] === "v1" ? segments.slice(2) : segments;
  const name = rest[0];
  return name !== undefined && ALLOWED.has(name) ? (name as FunctionName) : null;
}
