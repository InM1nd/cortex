import { useEffect, useState } from "react";

export type Route =
  | { view: "review" }
  | { view: "notes"; noteId: string | null; promote: boolean; project: string | null }
  | { view: "map" }
  | { view: "projects" }
  | { view: "secrets"; secretId: string | null }
  | { view: "trash" }
  | { view: "settings" };

/**
 * `#/notes/<id>?promote=1&project=<key>` → route. Pre-redesign hashes still work: `inbox` and
 * `harvest` land on Review, `graph` on Map. Unknown hashes land on Review; a non-UUID note id is ignored.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const [view, id] = path.split("/");
  const params = new URLSearchParams(query);
  switch (view) {
    case "notes":
      return { view: "notes", noteId: id && UUID.test(id) ? id : null, promote: params.get("promote") === "1", project: params.get("project") };
    case "map":
    case "graph":
      return { view: "map" };
    case "projects":
      return { view: "projects" };
    case "secrets":
      return { view: "secrets", secretId: id && UUID.test(id) ? id : null };
    case "trash":
      return { view: "trash" };
    case "settings":
      return { view: "settings" };
    default:
      return { view: "review" };
  }
}

export function navigate(hash: string): void {
  window.location.hash = hash;
}

export function noteHref(id: string, promote = false): string {
  return `#/notes/${id}${promote ? "?promote=1" : ""}`;
}

/** By id: a URL never carries more about a secret. */
export function secretHref(id: string): string {
  return `#/secrets/${id}`;
}

/** Notes filtered to one project (`null` = all notes). */
export function projectHref(project: string | null): string {
  return project === null ? "#/notes" : `#/notes?project=${encodeURIComponent(project)}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
