import { useCallback, useEffect, useState } from "react";
import { cacheProjects, getCachedProjects } from "../lib/db";
import { listProjects, type ProjectRow } from "../lib/notes";
import { useClient } from "./app";

/** Projects from the server, falling back to the SQLite cache when offline. */
export function useProjects() {
  const client = useClient();
  const [projects, setProjects] = useState<ProjectRow[]>([]);

  const reload = useCallback(async () => {
    try {
      const rows = await listProjects(client);
      setProjects(rows);
      await cacheProjects(rows);
    } catch {
      setProjects(await getCachedProjects());
    }
  }, [client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const add = useCallback((project: ProjectRow) => {
    setProjects((current) => [...current.filter((p) => p.key !== project.key), project].sort((a, b) => a.key.localeCompare(b.key)));
  }, []);

  return { projects, reload, add };
}
