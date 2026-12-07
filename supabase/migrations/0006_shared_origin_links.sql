-- Harvest promotes reusable notes to `_shared`, which left them unlinked from the project they came from.
-- Link each live Shared note to its origin repo's project card (type = 'project', project_key =
-- source->>'repo_key', same owner) as `derived_from`. Idempotent: the links primary key
-- (from_id, to_id, kind) plus ON CONFLICT DO NOTHING makes re-runs a no-op. Notes without a matching
-- card are skipped; if a repo has several cards, a live, most recently updated one wins.
INSERT INTO public.links (owner_id, from_id, to_id, kind, created_by, confirmed, reason)
SELECT DISTINCT ON (s.id)
  s.owner_id, s.id, p.id, 'derived_from', 'agent', true, 'Harvested from this project'
FROM public.notes AS s
JOIN public.notes AS p
  ON p.owner_id = s.owner_id
 AND p.type = 'project'
 AND p.project_key = s.source->>'repo_key'
WHERE s.project_key = '_shared'
  AND s.status <> 'archived'
  AND s.source->>'repo_key' IS NOT NULL
  AND p.id <> s.id
ORDER BY s.id, (p.status = 'archived'), p.updated_at DESC
ON CONFLICT DO NOTHING;
