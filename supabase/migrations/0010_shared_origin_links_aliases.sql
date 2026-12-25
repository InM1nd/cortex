-- 0006 linked `_shared` notes to their origin project card only when source->>'repo_key' equals the
-- project key. A fork's notes carry the fork's key while the project is stored under the upstream key
-- with the fork in projects.aliases, so they stayed unlinked. Match the key or any alias.
--
-- Idempotent: a note that already has a `derived_from` link to any card of a matching project is
-- skipped, so a re-run adds nothing even when a project has several cards. If several projects match,
-- the exact key wins over an alias; then a live card over an archived one, then the most recently
-- updated. Trashed notes and cards (0008) are ignored.
INSERT INTO public.links (owner_id, from_id, to_id, kind, created_by, confirmed, reason)
SELECT DISTINCT ON (s.id)
  s.owner_id, s.id, c.id, 'derived_from', 'agent', true, 'Harvested from this project'
FROM public.notes AS s
JOIN public.projects AS p
  ON p.owner_id = s.owner_id
 AND p.key <> '_shared'
 AND (p.key = s.source->>'repo_key' OR s.source->>'repo_key' = ANY (p.aliases))
JOIN public.notes AS c
  ON c.owner_id = s.owner_id
 AND c.type = 'project'
 AND c.project_key = p.key
 AND c.deleted_at IS NULL
WHERE s.project_key = '_shared'
  AND s.status <> 'archived'
  AND s.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.links AS l
    JOIN public.notes AS lc
      ON lc.owner_id = l.owner_id AND lc.id = l.to_id AND lc.type = 'project'
    JOIN public.projects AS lp
      ON lp.owner_id = lc.owner_id AND lp.key = lc.project_key
    WHERE l.owner_id = s.owner_id
      AND l.from_id = s.id
      AND l.kind = 'derived_from'
      AND (lp.key = s.source->>'repo_key' OR s.source->>'repo_key' = ANY (lp.aliases))
  )
ORDER BY s.id, (p.key = s.source->>'repo_key') DESC, (c.status = 'archived'), c.updated_at DESC, c.id
ON CONFLICT DO NOTHING;
