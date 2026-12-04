import { useEffect, useState } from "react";

export type Route =
  | { view: "inbox" }
  | { view: "harvest" }
  | { view: "notes"; noteId: string | null; promote: boolean }
  | { view: "graph" }
  | { view: "settings" };

/** `#/notes/<id>?promote=1` → route. Unknown hashes land on the Inbox. */
export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const [view, id] = path.split("/");
  switch (view) {
    case "harvest":
      return { view: "harvest" };
    case "notes":
      return { view: "notes", noteId: id || null, promote: new URLSearchParams(query).get("promote") === "1" };
    case "graph":
      return { view: "graph" };
    case "settings":
      return { view: "settings" };
    default:
      return { view: "inbox" };
  }
}

export function navigate(hash: string): void {
  window.location.hash = hash;
}

export function noteHref(id: string, promote = false): string {
  return `#/notes/${id}${promote ? "?promote=1" : ""}`;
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
