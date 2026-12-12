-- Trash for notes: soft delete, restore, and a daily purge 30 days after deletion. Idempotent: safe to re-run.
--   * notes.deleted_at: NULL = live, set = in Trash. `status` is untouched, so an archived note restores archived.
--     It is outside the versioned columns of cortex_notes_before_write and the embed trigger condition, so
--     trashing or restoring neither bumps version/updated_at nor re-embeds the note.
--   * search_notes skips trashed notes (same signature and grants as 0003; only the `scoped` filter changed).
--   * Deleting an attachment row (directly or by note cascade) queues its file in cortex_storage_cleanup.
--   * cortex_purge_trash(): pg_cron job, hard-deletes notes trashed more than 30 days ago.
--   * cortex_delete_notes_forever(ids): "Delete forever" / "Empty trash"; SECURITY INVOKER, so RLS applies,
--     and it only deletes the caller's notes that are already in Trash.

SET search_path = public, extensions;

ALTER TABLE public.notes ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE INDEX IF NOT EXISTS notes_trash_idx ON public.notes (owner_id, deleted_at) WHERE deleted_at IS NOT NULL;

-- FORCE RLS binds the table owner too; the SECURITY DEFINER purge job runs as that owner.
DROP POLICY IF EXISTS notes_maintenance ON public.notes;
DO $$
BEGIN
  EXECUTE format('CREATE POLICY notes_maintenance ON public.notes FOR ALL TO %I USING (true) WITH CHECK (true)',
    current_user);
END $$;

-- ---------------------------------------------------------------------------
-- search_notes: live notes only
-- ---------------------------------------------------------------------------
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
-- Attachment files follow their rows
-- ---------------------------------------------------------------------------
-- Direct DELETE on storage.objects is blocked, so the file is queued for the Storage API (as cortex_expire_audio does).
CREATE OR REPLACE FUNCTION public.cortex_queue_attachment_cleanup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  INSERT INTO public.cortex_storage_cleanup (owner_id, bucket, path) VALUES (OLD.owner_id, 'files', OLD.storage_path);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS attachments_queue_cleanup ON public.attachments;
CREATE TRIGGER attachments_queue_cleanup AFTER DELETE ON public.attachments
  FOR EACH ROW EXECUTE FUNCTION public.cortex_queue_attachment_cleanup();

-- ---------------------------------------------------------------------------
-- Purge and delete forever
-- ---------------------------------------------------------------------------
-- Links, attachments and promotions cascade; attachment files are queued by the trigger above.
CREATE OR REPLACE FUNCTION public.cortex_purge_trash()
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_count int;
BEGIN
  DELETE FROM public.notes WHERE deleted_at < now() - interval '30 days';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

CREATE OR REPLACE FUNCTION public.cortex_delete_notes_forever(p_ids uuid[])
RETURNS int
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner uuid := auth.uid();
  v_count int;
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'cortex_delete_notes_forever requires an authenticated user' USING ERRCODE = '28000';
  END IF;
  DELETE FROM public.notes
  WHERE id = ANY (p_ids) AND owner_id = v_owner AND deleted_at IS NOT NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

REVOKE ALL ON FUNCTION public.cortex_queue_attachment_cleanup() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cortex_purge_trash() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cortex_purge_trash() TO service_role;
REVOKE ALL ON FUNCTION public.cortex_delete_notes_forever(uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.cortex_delete_notes_forever(uuid[]) TO authenticated;

DO $$
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE NOTICE 'cortex: cron schema missing, trash purge not scheduled';
    RETURN;
  END IF;
  PERFORM cron.schedule('cortex-purge-trash', '45 3 * * *', 'SELECT public.cortex_purge_trash()');
END $$;
