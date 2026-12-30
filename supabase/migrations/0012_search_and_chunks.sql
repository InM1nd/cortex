-- Search calibration, retries for failed indexing, and search inside long attachments. Idempotent.
--   * attachment_chunks: overlapping pieces of an attachment's text, written by the `embed` function.
--     Derived data: owners can only read it.
--   * An attachment that becomes ready, or whose text changes, is sent to `embed` for chunking.
--   * cortex_retry_attachments() and cortex_retry_embeddings(): pg_cron jobs for files that failed to
--     process and for notes or chunks left without an embedding. They also backfill existing attachments.
--   * search_notes, same signature and grants as 0009:
--       - attachment chunks count towards full text and vector ranks of their note;
--       - vector cut-off 0.37 instead of 0.65, and no more than 0.08 behind the nearest note;
--       - untouched "Untitled" notes with no text and no files are skipped.
--
-- Cut-offs come from scripts/search-benchmark.mjs on 278 searchable notes with gemini-embedding-001: the
-- expected note was at most 0.357 away for 75 related queries (at most 0.069 behind the nearest note), while
-- the nearest note for 38 unrelated queries was 0.394 away at the median, so 0.65 let all of them through.
-- Re-run the benchmark after changing settings.embed_model: distances of another model do not compare, and
-- vectors stored by the old model must be cleared (set embedding to NULL and the cron job refills them).

SET search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- attachment_chunks
-- ---------------------------------------------------------------------------
ALTER TABLE public.attachments ADD COLUMN IF NOT EXISTS retry_count int NOT NULL DEFAULT 0 CHECK (retry_count >= 0);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attachments_owner_id_key'
                   AND conrelid = 'public.attachments'::regclass) THEN
    ALTER TABLE public.attachments ADD CONSTRAINT attachments_owner_id_key UNIQUE (owner_id, id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.attachment_chunks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      uuid NOT NULL DEFAULT auth.uid(),
  attachment_id uuid NOT NULL,
  chunk_index   int NOT NULL CHECK (chunk_index >= 0),
  content       text NOT NULL CHECK (content <> '' AND char_length(content) <= 4000),
  fts           tsvector GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, content), 'C')) STORED,
  embedding     vector(768),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attachment_chunks_position_key UNIQUE (attachment_id, chunk_index),
  CONSTRAINT attachment_chunks_attachment_fk FOREIGN KEY (owner_id, attachment_id)
    REFERENCES public.attachments (owner_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS attachment_chunks_owner_idx ON public.attachment_chunks (owner_id, attachment_id);
CREATE INDEX IF NOT EXISTS attachment_chunks_fts_idx ON public.attachment_chunks USING gin (fts);
CREATE INDEX IF NOT EXISTS attachment_chunks_embedding_idx
  ON public.attachment_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS attachment_chunks_pending_idx
  ON public.attachment_chunks (attachment_id) WHERE embedding IS NULL;

ALTER TABLE public.attachment_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachment_chunks FORCE ROW LEVEL SECURITY;
-- Supabase default privileges grant everything on a new table.
REVOKE ALL ON public.attachment_chunks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.attachment_chunks TO authenticated;
GRANT ALL ON public.attachment_chunks TO service_role;
DROP POLICY IF EXISTS attachment_chunks_owner_select ON public.attachment_chunks;
CREATE POLICY attachment_chunks_owner_select ON public.attachment_chunks FOR SELECT TO authenticated
  USING (owner_id = (SELECT auth.uid()));

-- FORCE RLS binds the table owner too; the SECURITY DEFINER trigger and jobs below run as that owner.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['attachments', 'attachment_chunks'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_maintenance', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO %I USING (true) WITH CHECK (true)',
      t || '_maintenance', t, current_user);
  END LOOP;
END $$;

-- Makes the stored chunks equal to p_chunks. A changed chunk gets a new id, so an embedding computed for
-- its old text cannot land on it; unchanged chunks keep their embedding.
CREATE OR REPLACE FUNCTION public.cortex_sync_attachment_chunks(p_attachment_id uuid, p_chunks text[])
RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
  DELETE FROM public.attachment_chunks c
   WHERE c.attachment_id = p_attachment_id
     AND c.content IS DISTINCT FROM p_chunks[c.chunk_index + 1];
  INSERT INTO public.attachment_chunks (owner_id, attachment_id, chunk_index, content)
  SELECT a.owner_id, a.id, u.n - 1, u.content
    FROM public.attachments a, unnest(p_chunks) WITH ORDINALITY AS u(content, n)
   WHERE a.id = p_attachment_id
  ON CONFLICT (attachment_id, chunk_index) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.cortex_sync_attachment_chunks(uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cortex_sync_attachment_chunks(uuid, text[]) TO service_role;

-- Old chunks go right away: if the webhook is lost, the cron job sees an attachment without chunks.
CREATE OR REPLACE FUNCTION public.notify_embed_attachment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF (NEW.summary, NEW.extracted_text) IS DISTINCT FROM (OLD.summary, OLD.extracted_text) THEN
    DELETE FROM public.attachment_chunks WHERE attachment_id = NEW.id;
  END IF;
  PERFORM public.cortex_invoke_function('embed', jsonb_build_object('attachment_id', NEW.id));
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.notify_embed_attachment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS attachments_notify_embed ON public.attachments;
CREATE TRIGGER attachments_notify_embed AFTER UPDATE ON public.attachments
  FOR EACH ROW WHEN (NEW.status = 'ready' AND (OLD.status, OLD.summary, OLD.extracted_text)
                     IS DISTINCT FROM (NEW.status, NEW.summary, NEW.extracted_text))
  EXECUTE FUNCTION public.notify_embed_attachment();

-- ---------------------------------------------------------------------------
-- Empty notes
-- ---------------------------------------------------------------------------
-- A note nobody has written in: the apps create it as "Untitled" or "Untitled note". A title alone is content.
-- Same rule as isEmptyNote in supabase/functions/embed/handler.ts.
CREATE OR REPLACE FUNCTION public.cortex_note_is_empty(p_title text, p_summary text, p_body text)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT btrim(p_title) IN ('', 'Untitled', 'Untitled note') AND p_summary !~ '\S' AND p_body !~ '\S'
$$;

-- ---------------------------------------------------------------------------
-- Retry jobs
-- ---------------------------------------------------------------------------
-- Failed files are retried after 5 min, 20 min, 80 min, 5 h and 21 h, so an overloaded model has time to
-- recover. Queued or processing for 10 minutes means the run died: a worker lives 400 s at most.
CREATE OR REPLACE FUNCTION public.cortex_retry_attachments()
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_count int := 0;
  v_row   record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.cortex_internal_config
     WHERE key = 'functions_base_url' AND btrim(value) <> ''
  ) THEN
    RETURN 0;
  END IF;

  FOR v_row IN
    SELECT a.id, a.status FROM public.attachments a
     WHERE a.retry_count < 5
       AND a.updated_at < now() - interval '5 minutes' * power(4, a.retry_count)
       AND ((a.status = 'failed' AND coalesce(a.error, '') NOT LIKE 'unsupported file type%')
            OR (a.status = 'ready' AND a.extracted_text IS NULL)
            OR (a.status IN ('queued', 'processing') AND a.updated_at < now() - interval '10 minutes'))
     ORDER BY a.updated_at
     LIMIT 5
     FOR UPDATE SKIP LOCKED
  LOOP
    -- attachments_notify_requeue calls process-file when the status changes to queued.
    UPDATE public.attachments SET status = 'queued', retry_count = retry_count + 1 WHERE id = v_row.id;
    IF v_row.status = 'queued' THEN
      PERFORM public.cortex_invoke_function('process-file', jsonb_build_object('attachment_id', v_row.id));
    END IF;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;

-- shortcut: no attempt counter, a random pick keeps rows that always fail from blocking the rest; add a
-- counter if such rows pile up. The limits leave room for queries within 100 embedding requests a minute:
-- one `embed` run handles up to 20 chunks.
CREATE OR REPLACE FUNCTION public.cortex_retry_embeddings()
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_count int := 0;
  v_body  jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.cortex_internal_config
     WHERE key = 'functions_base_url' AND btrim(value) <> ''
  ) THEN
    RETURN 0;
  END IF;

  FOR v_body IN
    (SELECT jsonb_build_object('note_id', n.id) FROM public.notes n
      WHERE n.embedding IS NULL
        AND n.deleted_at IS NULL
        AND n.updated_at < now() - interval '10 minutes'
        AND NOT public.cortex_note_is_empty(n.title, n.summary, n.body_md)
      ORDER BY random() LIMIT 20)
    UNION ALL
    (SELECT jsonb_build_object('attachment_id', a.id) FROM public.attachments a
      WHERE a.status = 'ready'
        AND a.updated_at < now() - interval '10 minutes'
        AND concat(a.summary, a.extracted_text) ~ '\S'
        AND (NOT EXISTS (SELECT 1 FROM public.attachment_chunks c WHERE c.attachment_id = a.id)
             OR EXISTS (SELECT 1 FROM public.attachment_chunks c WHERE c.attachment_id = a.id AND c.embedding IS NULL))
      ORDER BY random() LIMIT 2)
  LOOP
    PERFORM public.cortex_invoke_function('embed', v_body);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;

REVOKE ALL ON FUNCTION public.cortex_retry_attachments() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cortex_retry_embeddings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cortex_retry_attachments() TO service_role;
GRANT EXECUTE ON FUNCTION public.cortex_retry_embeddings() TO service_role;

DO $$
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE NOTICE 'cortex: cron schema missing, attachment and embedding retries not scheduled';
    RETURN;
  END IF;
  PERFORM cron.schedule('cortex-retry-attachments', '*/5 * * * *', 'SELECT public.cortex_retry_attachments()');
  PERFORM cron.schedule('cortex-retry-embeddings', '*/5 * * * *', 'SELECT public.cortex_retry_embeddings()');
END $$;

-- ---------------------------------------------------------------------------
-- search_notes
-- ---------------------------------------------------------------------------
-- Body is 0009_search_vector_threshold.sql except the empty-note filter in `scoped`, the chunk half of
-- attachment_hits, chunk_distances, distances and vector_ranked.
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
    AND (NOT public.cortex_note_is_empty(n.title, n.summary, n.body_md)
         OR EXISTS (SELECT 1 FROM public.attachments a WHERE a.owner_id = n.owner_id AND a.note_id = n.id))
    AND (p_types IS NULL OR n.type = ANY (p_types))
    AND (p_statuses IS NULL OR n.status = ANY (p_statuses))
    AND (qp.project IS NULL
         OR n.project_key = qp.project
         OR (coalesce(p_include_shared, true) AND n.project_key = '_shared'))
),
attachment_hits AS (
  SELECT h.note_id, max(h.rank) AS rank
  FROM (
    SELECT a.note_id, ts_rank_cd(a.fts, qp.tsq) AS rank
    FROM public.attachments a, query qp
    WHERE qp.tsq IS NOT NULL
      AND a.owner_id = qp.owner
      AND a.note_id IS NOT NULL
      AND a.status = 'ready'
      AND a.fts @@ qp.tsq
    UNION ALL
    SELECT a.note_id, ts_rank_cd(c.fts, qp.tsq)
    FROM query qp
    JOIN public.attachment_chunks c ON c.owner_id = qp.owner AND c.fts @@ qp.tsq
    JOIN public.attachments a ON a.id = c.attachment_id
    WHERE a.note_id IS NOT NULL
      AND a.status = 'ready'
  ) h
  GROUP BY h.note_id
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
chunk_distances AS (
  SELECT a.note_id, min(c.embedding <=> p_embedding) AS distance
  FROM query qp
  JOIN public.attachment_chunks c ON c.owner_id = qp.owner AND c.embedding IS NOT NULL
  JOIN public.attachments a ON a.id = c.attachment_id
  WHERE p_embedding IS NOT NULL
    AND a.note_id IS NOT NULL
    AND a.status = 'ready'
  GROUP BY a.note_id
),
-- A note is as close as its own text or its best attachment chunk, so it gets one vector rank.
distances AS (
  SELECT s.id, least(s.embedding <=> p_embedding, cd.distance) AS distance
  FROM scoped s
  LEFT JOIN chunk_distances cd ON cd.note_id = s.id
  WHERE p_embedding IS NOT NULL
),
-- Only semantically close notes get a vector rank (see header): <=> is cosine distance.
vector_ranked AS (
  SELECT d.id, row_number() OVER (ORDER BY d.distance, d.id) AS rnk
  FROM distances d
  WHERE d.distance <= least(0.37, (SELECT min(distance) FROM distances) + 0.08)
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
