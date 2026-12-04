import { redirectSystemPathFor } from "../src/lib/deepLinks";

/** Rewrites incoming system URLs (widget, tile, share intent) to app routes before routing. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    return redirectSystemPathFor(path);
  } catch {
    return "/";
  }
}
