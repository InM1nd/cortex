-- Security hardening on top of 0001/0002. Idempotent: safe to re-run.
--   * internal tables: FORCE RLS, no grants or policies for PUBLIC/anon/authenticated
--   * search_notes: an authenticated caller can never scope the search to another owner
--   * captures.audio_path / attachments.storage_path must live under `<owner_id>/` with no
--     `.`/`..` segments, so service-role functions never download another user's object
--   * storage.objects policies reject `.`/`..` path segments (`<uid>/../<other>/x.m4a`)

SET search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- Internal tables
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t   text;
  pol record;
BEGIN
  FOREACH t IN ARRAY ARRAY['cortex_internal_config', 'cortex_storage_cleanup'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', t);
    FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', pol.policyname, t);
    END LOOP;
  END LOOP;
  -- FORCE RLS binds the table owner too; the SECURITY DEFINER jobs (owner) still need access.
  FOREACH t IN ARRAY ARRAY['cortex_internal_config', 'cortex_storage_cleanup'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO %I USING (true) WITH CHECK (true)',
      t || '_maintenance', t, current_user);
  END LOOP;
END $$;
REVOKE ALL ON SEQUENCE public.cortex_storage_cleanup_id_seq FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Owned storage paths
-- ---------------------------------------------------------------------------
-- True when p_path is `<p_owner>/...` with no empty, `.` or `..` segment and no backslash.
CREATE OR REPLACE FUNCTION public.cortex_is_owned_path(p_owner uuid, p_path text)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_owner IS NOT NULL
     AND p_path IS NOT NULL
     AND split_part(p_path, '/', 1) = p_owner::text
     AND p_path !~ '(^|/)\.{0,2}(/|$)'
     AND position(E'\\' IN p_path) = 0
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'captures_audio_path_owned'
                   AND conrelid = 'public.captures'::regclass) THEN
    ALTER TABLE public.captures ADD CONSTRAINT captures_audio_path_owned
      CHECK (audio_path IS NULL OR public.cortex_is_owned_path(owner_id, audio_path));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attachments_storage_path_owned'
                   AND conrelid = 'public.attachments'::regclass) THEN
    ALTER TABLE public.attachments ADD CONSTRAINT attachments_storage_path_owned
      CHECK (public.cortex_is_owned_path(owner_id, storage_path));
  END IF;
END $$;

-- Storage: same rule on object names. Default deny stays if this role cannot manage policies.
DO $$
DECLARE
  op text;
  v_rule text := 'bucket_id IN (''audio'', ''files'')
     AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
     AND public.cortex_is_owned_path((SELECT auth.uid()), name)';
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'cortex: storage schema missing, storage policies not hardened';
    RETURN;
  END IF;
  BEGIN
    FOREACH op IN ARRAY ARRAY['select', 'insert', 'update', 'delete'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', 'cortex_own_folder_' || op);
      IF op = 'insert' THEN
        EXECUTE format('CREATE POLICY %I ON storage.objects FOR INSERT TO authenticated WITH CHECK (%s)',
          'cortex_own_folder_' || op, v_rule);
      ELSIF op = 'update' THEN
        EXECUTE format('CREATE POLICY %I ON storage.objects FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)',
          'cortex_own_folder_' || op, v_rule, v_rule);
      ELSE
        EXECUTE format('CREATE POLICY %I ON storage.objects FOR %s TO authenticated USING (%s)',
          'cortex_own_folder_' || op, upper(op), v_rule);
      END IF;
    END LOOP;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE WARNING 'cortex: cannot replace storage.objects policies (%); add them as the storage owner', SQLERRM;
  END;
END $$;

-- ---------------------------------------------------------------------------
-- search_notes owner scoping
-- ---------------------------------------------------------------------------
-- p_owner_id exists for service_role callers (no auth.uid()). A signed-in caller may omit it or pass
-- its own id; any other id raises instead of silently searching someone else's notes.
CREATE OR REPLACE FUNCTION public.cortex_search_owner(p_owner_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NOT NULL AND p_owner_id IS NOT NULL AND p_owner_id <> v_uid THEN
    RAISE EXCEPTION 'search_notes: p_owner_id does not match the signed-in user' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce(v_uid, p_owner_id);
END $$;
REVOKE ALL ON FUNCTION public.cortex_search_owner(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cortex_search_owner(uuid) TO authenticated, service_role;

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
vector_ranked AS (
  SELECT s.id, row_number() OVER (ORDER BY s.embedding <=> p_embedding, s.id) AS rnk
  FROM scoped s
  WHERE p_embedding IS NOT NULL AND s.embedding IS NOT NULL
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

-- ---------------------------------------------------------------------------
-- SECURITY DEFINER functions: pinned search_path, never executable by anon/PUBLIC.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions, pg_temp', f.sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
  END LOOP;
END $$;
