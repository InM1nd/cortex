-- search_notes: cosine distance threshold on the vector branch.
--
-- Before: vector_ranked ranked every scoped note by `embedding <=> p_embedding` with no cut-off, so any
-- non-empty query filled `limit` through RRF. Generic queries ("best practices", "rules") with no
-- lexical hit returned the nearest notes of any stack instead of an honest empty result.
-- Now a note only enters the vector ranking when its cosine distance (`<=>`, matching the
-- `vector_cosine_ops` HNSW index in 0001_init.sql; 0 = same direction, 1 = orthogonal, 2 = opposite)
-- is at most 0.65. Full-text, trigram and recent branches are unchanged, so lexical hits still rank.
--
-- ponytail: 0.65 is an initial value, not calibrated against live gemini-embedding-001 distances.
-- Measure related vs unrelated pairs on the real notes and tune; make it a parameter only if callers
-- need different cut-offs (that changes the signature, core types and the search function).
--
-- Body is 0008_notes_trash.sql verbatim except vector_ranked: the `n.deleted_at IS NULL` trash
-- filter, cortex_search_owner() owner-spoofing guard, SECURITY INVOKER (RLS applies), pinned
-- search_path and REVOKE/GRANT stay.

CREATE OR REPLACE FUNCTION public.search_notes(
  p_query          text,
  p_embedding      vector(768) DEFAULT NULL,
  p_project_key    text DEFAULT NULL,
  p_include_shared boolean DEFAULT true,
  p_types          text[] DEFAULT NULL,
  p_statuses       text[] DEFAULT ARRAY['active', 'proposed'],
  p_limit          int DEFAULT 20,
  p_owner_id       uuid DEFAULT NULL
)
RETURNS TABLE (
  id             uuid,
  project_key    text,
  slug           text,
  type           text,
  title          text,
  summary        text,
  status         text,
  stale          boolean,
  token_estimate int,
  tags           text[],
  score          double precision,
  updated_at     timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
WITH params AS (
  SELECT
    public.cortex_search_owner(p_owner_id) AS owner,
    nullif(btrim(coalesce(p_query, '')), '') AS q,
    least(greatest(coalesce(p_limit, 20), 1), 100) AS lim
),
query AS (
  SELECT p.*,
         CASE WHEN p.q IS NULL THEN NULL ELSE websearch_to_tsquery('simple'::regconfig, p.q) END AS tsq,
         CASE
           WHEN p_project_key IS NULL OR p_project_key = '*' THEN NULL
           ELSE coalesce(
             (SELECT pr.key FROM public.projects pr
               WHERE pr.owner_id = p.owner
                 AND (pr.key = p_project_key OR p_project_key = ANY (pr.aliases))
               ORDER BY (pr.key = p_project_key) DESC, pr.key
               LIMIT 1),
             p_project_key)
         END AS project
  FROM params p
),
-- shortcut: `scoped` is materialized, so ranking scans the user's notes and computes exact vector
-- distances; fine to ~50k notes. Inline the filters per branch to use the GIN/HNSW indexes beyond that.
scoped AS (
  SELECT n.id, n.fts, n.title, n.summary, n.embedding, n.updated_at
  FROM public.notes n, query qp
  WHERE n.owner_id = qp.owner
    AND n.deleted_at IS NULL
    AND (p_types IS NULL OR n.type = ANY (p_types))
    AND (p_statuses IS NULL OR n.status = ANY (p_statuses))
    AND (qp.project IS NULL
         OR n.project_key = qp.project
         OR (coalesce(p_include_shared, true) AND n.project_key = '_shared'))
),
attachment_hits AS (
  SELECT a.note_id, max(ts_rank_cd(a.fts, qp.tsq)) AS rank
  FROM public.attachments a, query qp
  WHERE qp.tsq IS NOT NULL
    AND a.owner_id = qp.owner
    AND a.note_id IS NOT NULL
    AND a.status = 'ready'
    AND a.fts @@ qp.tsq
  GROUP BY a.note_id
),
fts_ranked AS (
  SELECT s.id,
         row_number() OVER (
           ORDER BY (CASE WHEN s.fts @@ qp.tsq THEN ts_rank_cd(s.fts, qp.tsq) ELSE 0 END
                     + coalesce(ah.rank, 0)) DESC, s.id) AS rnk
  FROM scoped s
  CROSS JOIN query qp
  LEFT JOIN attachment_hits ah ON ah.note_id = s.id
  WHERE qp.tsq IS NOT NULL AND (s.fts @@ qp.tsq OR ah.note_id IS NOT NULL)
),
trgm_ranked AS (
  SELECT s.id,
         row_number() OVER (
           ORDER BY greatest(word_similarity(qp.q, s.title), word_similarity(qp.q, s.summary)) DESC, s.id) AS rnk
  FROM scoped s, query qp
  WHERE qp.q IS NOT NULL AND (qp.q <% s.title OR qp.q <% s.summary)
),
-- Only semantically close notes get a vector rank (see header): <=> is cosine distance.
vector_ranked AS (
  SELECT s.id, row_number() OVER (ORDER BY s.embedding <=> p_embedding, s.id) AS rnk
  FROM scoped s
  WHERE p_embedding IS NOT NULL AND s.embedding IS NOT NULL
    AND (s.embedding <=> p_embedding) <= 0.65
),
recent_ranked AS (
  SELECT s.id, row_number() OVER (ORDER BY s.updated_at DESC, s.id) AS rnk
  FROM scoped s, query qp
  WHERE qp.q IS NULL AND p_embedding IS NULL
),
fused AS (
  SELECT r.id, sum(1.0 / (60 + r.rnk))::double precision AS score
  FROM (
    SELECT id, rnk FROM fts_ranked WHERE rnk <= (SELECT lim * 4 FROM params)
    UNION ALL SELECT id, rnk FROM trgm_ranked WHERE rnk <= (SELECT lim * 4 FROM params)
    UNION ALL SELECT id, rnk FROM vector_ranked WHERE rnk <= (SELECT lim * 4 FROM params)
    UNION ALL SELECT id, rnk FROM recent_ranked
  ) r
  GROUP BY r.id
)
SELECT n.id, n.project_key, n.slug, n.type, n.title, n.summary, n.status, n.stale,
       n.token_estimate, n.tags, f.score, n.updated_at
FROM fused f
JOIN public.notes n ON n.id = f.id
ORDER BY f.score DESC, n.updated_at DESC, n.id
LIMIT (SELECT lim FROM params)
$$;

REVOKE ALL ON FUNCTION public.search_notes(text, vector, text, boolean, text[], text[], int, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_notes(text, vector, text, boolean, text[], text[], int, uuid)
  TO authenticated, service_role;
