-- Cortex schema v1. Idempotent: safe to re-run on self-hosted Supabase (Postgres 15+) and Cloud.

SET search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
-- An existing install in `public` is kept; the search_path above resolves either location.
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- pg_net and pg_cron need shared_preload_libraries; webhooks and jobs are skipped when absent.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_net;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'cortex: pg_net unavailable (%), webhooks disabled', SQLERRM;
END $$;

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'cortex: pg_cron unavailable (%), scheduled jobs disabled', SQLERRM;
END $$;

-- ---------------------------------------------------------------------------
-- Internal config (functions_base_url, webhook_secret). No user access.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cortex_internal_config (
  key   text PRIMARY KEY,
  value text NOT NULL
);
ALTER TABLE public.cortex_internal_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cortex_internal_config FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cortex_internal_config TO service_role;

-- Storage objects to delete through the Storage API (direct DELETE on storage.objects is blocked).
CREATE TABLE IF NOT EXISTS public.cortex_storage_cleanup (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id   uuid NOT NULL,
  bucket     text NOT NULL,
  path       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.cortex_storage_cleanup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cortex_storage_cleanup FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cortex_storage_cleanup TO service_role;

-- ---------------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cortex_immutable_array_to_string(p_values text[], p_sep text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT array_to_string(p_values, p_sep) $$;

CREATE OR REPLACE FUNCTION public.cortex_note_fts(p_title text, p_summary text, p_body text, p_tags text[])
RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT setweight(to_tsvector('simple'::regconfig, coalesce(p_title, '')), 'A')
      || setweight(to_tsvector('simple'::regconfig,
           coalesce(public.cortex_immutable_array_to_string(p_tags, ' '), '')), 'A')
      || setweight(to_tsvector('simple'::regconfig, coalesce(p_summary, '')), 'B')
      || setweight(to_tsvector('simple'::regconfig, coalesce(p_body, '')), 'C')
$$;

-- tsvector caps at 1 MB, so very long extracted text is indexed by its head only.
CREATE OR REPLACE FUNCTION public.cortex_attachment_fts(p_filename text, p_summary text, p_text text)
RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT setweight(to_tsvector('simple'::regconfig, coalesce(p_filename, '')), 'A')
      || setweight(to_tsvector('simple'::regconfig, coalesce(p_summary, '')), 'B')
      || setweight(to_tsvector('simple'::regconfig, left(coalesce(p_text, ''), 200000)), 'C')
$$;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.projects (
  owner_id          uuid NOT NULL DEFAULT auth.uid(),
  key               text NOT NULL CHECK (key <> ''),
  aliases           text[] NOT NULL DEFAULT '{}',
  title             text NOT NULL,
  summary           text,
  stack             text[] NOT NULL DEFAULT '{}',
  tabula_entry_path text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, key)
);

CREATE TABLE IF NOT EXISTS public.tandem_environments (
  owner_id        uuid NOT NULL DEFAULT auth.uid(),
  environment_key text NOT NULL CHECK (environment_key <> ''),
  label           text,
  last_seen       timestamptz,
  PRIMARY KEY (owner_id, environment_key)
);

CREATE TABLE IF NOT EXISTS public.project_environments (
  owner_id        uuid NOT NULL DEFAULT auth.uid(),
  project_key     text NOT NULL,
  environment_key text NOT NULL,
  last_seen       timestamptz,
  PRIMARY KEY (owner_id, project_key, environment_key),
  FOREIGN KEY (owner_id, project_key) REFERENCES public.projects (owner_id, key)
    ON UPDATE CASCADE ON DELETE CASCADE,
  FOREIGN KEY (owner_id, environment_key) REFERENCES public.tandem_environments (owner_id, environment_key)
    ON UPDATE CASCADE ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.captures (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL DEFAULT auth.uid(),
  client_id   uuid NOT NULL,
  source      text NOT NULL CHECK (source IN ('android', 'mac', 'mcp', 'share', 'tandem')),
  kind        text NOT NULL CHECK (kind IN ('text', 'audio')),
  raw_text    text CHECK (octet_length(raw_text) <= 100000),
  audio_path  text,
  transcript  text,
  status      text NOT NULL DEFAULT 'queued'
              CHECK (status IN ('queued', 'transcribing', 'triaging', 'proposed', 'accepted', 'discarded', 'failed')),
  proposal    jsonb,
  error       text,
  retry_count int NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT captures_owner_client_key UNIQUE (owner_id, client_id),
  CONSTRAINT captures_owner_id_key UNIQUE (owner_id, id),
  CONSTRAINT captures_text_has_body CHECK (kind <> 'text' OR raw_text IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS public.notes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       uuid NOT NULL DEFAULT auth.uid(),
  project_key    text,
  slug           text NOT NULL CHECK (slug <> ''),
  type           text NOT NULL CHECK (type IN (
                   'idea', 'task', 'note', 'research',
                   'solution', 'pattern', 'rule', 'snippet', 'decision', 'template', 'resource',
                   'project')),
  title          text NOT NULL,
  summary        text NOT NULL DEFAULT '',
  body_md        text NOT NULL DEFAULT '',
  tags           text[] NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'inbox'
                 CHECK (status IN ('inbox', 'proposed', 'draft', 'active', 'archived')),
  origin         text NOT NULL DEFAULT 'manual' CHECK (origin IN ('capture', 'harvest', 'agent', 'manual')),
  capture_id     uuid,
  source         jsonb NOT NULL DEFAULT '{}',
  stale          boolean NOT NULL DEFAULT false,
  dedupe_key     text,
  content_hash   text,
  token_estimate int GENERATED ALWAYS AS (ceil(octet_length(body_md) / 4.0)::int) STORED,
  version        int NOT NULL DEFAULT 1,
  fts            tsvector GENERATED ALWAYS AS (public.cortex_note_fts(title, summary, body_md, tags)) STORED,
  embedding      vector(768),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notes_body_bytes CHECK (octet_length(body_md) <= 6000),
  CONSTRAINT notes_summary_chars CHECK (char_length(summary) <= 200),
  CONSTRAINT notes_owner_id_key UNIQUE (owner_id, id),
  CONSTRAINT notes_owner_dedupe_key UNIQUE NULLS DISTINCT (owner_id, dedupe_key),
  -- Column-list SET NULL (PG15+) keeps owner_id intact; MATCH SIMPLE skips the check when project_key is NULL.
  CONSTRAINT notes_project_fk FOREIGN KEY (owner_id, project_key) REFERENCES public.projects (owner_id, key)
    ON UPDATE CASCADE ON DELETE SET NULL (project_key),
  CONSTRAINT notes_capture_fk FOREIGN KEY (owner_id, capture_id) REFERENCES public.captures (owner_id, id)
    ON DELETE SET NULL (capture_id)
);

CREATE TABLE IF NOT EXISTS public.attachments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       uuid NOT NULL DEFAULT auth.uid(),
  note_id        uuid,
  capture_id     uuid,
  storage_path   text NOT NULL,
  filename       text NOT NULL,
  mime           text NOT NULL,
  bytes          bigint NOT NULL CHECK (bytes > 0 AND bytes <= 26214400),
  sha256         text,
  summary        text,
  extracted_text text,
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  error          text,
  fts            tsvector GENERATED ALWAYS AS (public.cortex_attachment_fts(filename, summary, extracted_text)) STORED,
  embedding      vector(768),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attachments_note_fk FOREIGN KEY (owner_id, note_id) REFERENCES public.notes (owner_id, id)
    ON DELETE CASCADE,
  CONSTRAINT attachments_capture_fk FOREIGN KEY (owner_id, capture_id) REFERENCES public.captures (owner_id, id)
    ON DELETE SET NULL (capture_id)
);

-- Composite FKs pin both endpoints to the link owner, so no cross-user links can exist.
CREATE TABLE IF NOT EXISTS public.links (
  owner_id   uuid NOT NULL DEFAULT auth.uid(),
  from_id    uuid NOT NULL,
  to_id      uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('relates', 'derived_from', 'duplicates', 'implements', 'supersedes')),
  created_by text NOT NULL DEFAULT 'user' CHECK (created_by IN ('llm', 'user', 'agent')),
  confirmed  boolean NOT NULL DEFAULT false,
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_id, to_id, kind),
  CONSTRAINT links_not_self CHECK (from_id <> to_id),
  CONSTRAINT links_from_fk FOREIGN KEY (owner_id, from_id) REFERENCES public.notes (owner_id, id) ON DELETE CASCADE,
  CONSTRAINT links_to_fk FOREIGN KEY (owner_id, to_id) REFERENCES public.notes (owner_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.promotions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        uuid NOT NULL DEFAULT auth.uid(),
  note_id         uuid NOT NULL,
  environment_key text NOT NULL,
  project_key     text,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'created', 'failed')),
  card_id         text,
  card_status     text,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  claimed_at      timestamptz,
  completed_at    timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promotions_note_fk FOREIGN KEY (owner_id, note_id) REFERENCES public.notes (owner_id, id)
    ON DELETE CASCADE,
  CONSTRAINT promotions_environment_fk FOREIGN KEY (owner_id, environment_key)
    REFERENCES public.tandem_environments (owner_id, environment_key) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT promotions_project_fk FOREIGN KEY (owner_id, project_key) REFERENCES public.projects (owner_id, key)
    ON UPDATE CASCADE ON DELETE SET NULL (project_key)
);

CREATE TABLE IF NOT EXISTS public.settings (
  owner_id             uuid PRIMARY KEY DEFAULT auth.uid(),
  triage_provider      text NOT NULL DEFAULT 'anthropic' CHECK (triage_provider IN ('anthropic', 'gemini', 'openai')),
  triage_model         text NOT NULL DEFAULT 'claude-opus-5-5',
  triage_effort        text NOT NULL DEFAULT 'low' CHECK (triage_effort IN ('low', 'medium', 'high')),
  transcribe_model     text NOT NULL DEFAULT 'gemini-2.5-flash',
  embed_model          text NOT NULL DEFAULT 'gemini-embedding-001',
  audio_retention_days int NOT NULL DEFAULT 30 CHECK (audio_retention_days BETWEEN 1 AND 3650),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS notes_owner_project_slug_key
  ON public.notes (owner_id, COALESCE(project_key, '__unassigned__'), slug);
CREATE INDEX IF NOT EXISTS notes_fts_idx ON public.notes USING gin (fts);
CREATE INDEX IF NOT EXISTS notes_tags_idx ON public.notes USING gin (tags);
CREATE INDEX IF NOT EXISTS notes_title_trgm_idx ON public.notes USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS notes_summary_trgm_idx ON public.notes USING gin (summary gin_trgm_ops);
CREATE INDEX IF NOT EXISTS notes_embedding_idx ON public.notes USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS notes_owner_project_status_idx
  ON public.notes (owner_id, project_key, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS notes_capture_idx ON public.notes (owner_id, capture_id) WHERE capture_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS attachments_fts_idx ON public.attachments USING gin (fts);
CREATE INDEX IF NOT EXISTS attachments_embedding_idx ON public.attachments USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS attachments_note_idx ON public.attachments (owner_id, note_id);
CREATE INDEX IF NOT EXISTS attachments_capture_idx ON public.attachments (owner_id, capture_id);

CREATE INDEX IF NOT EXISTS captures_owner_status_idx ON public.captures (owner_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS links_to_idx ON public.links (owner_id, to_id);
CREATE INDEX IF NOT EXISTS links_from_idx ON public.links (owner_id, from_id);
CREATE INDEX IF NOT EXISTS promotions_owner_env_status_idx ON public.promotions (owner_id, environment_key, status);
CREATE INDEX IF NOT EXISTS promotions_note_idx ON public.promotions (owner_id, note_id);
CREATE INDEX IF NOT EXISTS project_environments_env_idx ON public.project_environments (owner_id, environment_key);

-- ---------------------------------------------------------------------------
-- Row level security: every user table is private to its owner.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'projects', 'tandem_environments', 'project_environments', 'captures', 'notes',
    'attachments', 'links', 'promotions', 'settings'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_owner_all', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated
         USING (owner_id = (SELECT auth.uid())) WITH CHECK (owner_id = (SELECT auth.uid()))',
      t || '_owner_all', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;

  -- FORCE RLS also binds the table owner; the SECURITY DEFINER maintenance jobs run as that owner.
  FOREACH t IN ARRAY ARRAY['captures', 'settings'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_maintenance', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO %I USING (true) WITH CHECK (true)',
      t || '_maintenance', t, current_user);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['projects', 'captures', 'attachments', 'promotions', 'settings'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS set_updated_at ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()', t);
  END LOOP;
END $$;

-- Optimistic concurrency: callers update with `WHERE version = <expected>`. The version and
-- updated_at move only when user-visible content changes, so embedding writes never conflict.
CREATE OR REPLACE FUNCTION public.cortex_notes_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_hash text := encode(digest(NEW.title || E'\n' || NEW.summary || E'\n' || NEW.body_md, 'sha256'), 'hex');
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
    NEW.content_hash := coalesce(NEW.content_hash, v_hash);
    RETURN NEW;
  END IF;

  IF (NEW.title, NEW.summary, NEW.body_md) IS DISTINCT FROM (OLD.title, OLD.summary, OLD.body_md) THEN
    IF NEW.content_hash IS NOT DISTINCT FROM OLD.content_hash THEN
      NEW.content_hash := v_hash;
    END IF;
    IF NEW.embedding IS NOT DISTINCT FROM OLD.embedding THEN
      NEW.embedding := NULL;
    END IF;
  END IF;

  IF (NEW.project_key, NEW.slug, NEW.type, NEW.title, NEW.summary, NEW.body_md, NEW.tags,
      NEW.status, NEW.source, NEW.stale, NEW.dedupe_key)
     IS DISTINCT FROM
     (OLD.project_key, OLD.slug, OLD.type, OLD.title, OLD.summary, OLD.body_md, OLD.tags,
      OLD.status, OLD.source, OLD.stale, OLD.dedupe_key) THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS notes_before_write ON public.notes;
CREATE TRIGGER notes_before_write BEFORE INSERT OR UPDATE ON public.notes
  FOR EACH ROW EXECUTE FUNCTION public.cortex_notes_before_write();

-- Fire-and-forget POST to an Edge Function. Never raises: a webhook failure must not lose a write.
CREATE OR REPLACE FUNCTION public.cortex_invoke_function(p_function text, p_body jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_base   text;
  v_secret text;
  v_id     bigint;
BEGIN
  SELECT value INTO v_base FROM public.cortex_internal_config WHERE key = 'functions_base_url';
  IF v_base IS NULL OR btrim(v_base) = '' OR to_regnamespace('net') IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT value INTO v_secret FROM public.cortex_internal_config WHERE key = 'webhook_secret';

  SELECT net.http_post(
    url := rtrim(btrim(v_base), '/') || '/' || p_function,
    body := p_body,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cortex-webhook-secret', coalesce(v_secret, '')),
    timeout_milliseconds := 10000
  ) INTO v_id;
  RETURN v_id;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cortex: invoking % failed: %', p_function, SQLERRM;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.notify_process_capture()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.cortex_invoke_function('process-capture', jsonb_build_object('capture_id', NEW.id));
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.notify_embed_note()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.cortex_invoke_function('embed', jsonb_build_object('note_id', NEW.id));
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.notify_process_file()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.cortex_invoke_function('process-file', jsonb_build_object('attachment_id', NEW.id));
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS captures_notify_insert ON public.captures;
CREATE TRIGGER captures_notify_insert AFTER INSERT ON public.captures
  FOR EACH ROW WHEN (NEW.status = 'queued') EXECUTE FUNCTION public.notify_process_capture();
DROP TRIGGER IF EXISTS captures_notify_requeue ON public.captures;
CREATE TRIGGER captures_notify_requeue AFTER UPDATE OF status ON public.captures
  FOR EACH ROW WHEN (NEW.status = 'queued' AND OLD.status IS DISTINCT FROM 'queued')
  EXECUTE FUNCTION public.notify_process_capture();

DROP TRIGGER IF EXISTS notes_notify_embed_insert ON public.notes;
CREATE TRIGGER notes_notify_embed_insert AFTER INSERT ON public.notes
  FOR EACH ROW EXECUTE FUNCTION public.notify_embed_note();
DROP TRIGGER IF EXISTS notes_notify_embed_update ON public.notes;
CREATE TRIGGER notes_notify_embed_update AFTER UPDATE ON public.notes
  FOR EACH ROW WHEN (OLD.content_hash IS DISTINCT FROM NEW.content_hash OR OLD.tags IS DISTINCT FROM NEW.tags)
  EXECUTE FUNCTION public.notify_embed_note();

DROP TRIGGER IF EXISTS attachments_notify_insert ON public.attachments;
CREATE TRIGGER attachments_notify_insert AFTER INSERT ON public.attachments
  FOR EACH ROW WHEN (NEW.status = 'queued') EXECUTE FUNCTION public.notify_process_file();
DROP TRIGGER IF EXISTS attachments_notify_requeue ON public.attachments;
CREATE TRIGGER attachments_notify_requeue AFTER UPDATE OF status ON public.attachments
  FOR EACH ROW WHEN (NEW.status = 'queued' AND OLD.status IS DISTINCT FROM 'queued')
  EXECUTE FUNCTION public.notify_process_file();

-- ---------------------------------------------------------------------------
-- Hybrid search: RRF over full text (+ attachments), trigram and vector rankings.
-- SECURITY INVOKER, so RLS applies. p_owner_id scopes service_role callers, which bypass RLS.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.search_notes(text, vector, text, boolean, text[], text[], int, uuid);
CREATE FUNCTION public.search_notes(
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
    coalesce(p_owner_id, auth.uid()) AS owner,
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

-- ---------------------------------------------------------------------------
-- Maintenance jobs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cortex_retry_stuck_captures()
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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
    SELECT c.id FROM public.captures c
     WHERE c.retry_count < 3
       AND (c.status = 'failed'
            OR (c.status IN ('queued', 'transcribing', 'triaging') AND c.updated_at < now() - interval '10 minutes'))
     ORDER BY c.updated_at
     LIMIT 50
     FOR UPDATE SKIP LOCKED
  LOOP
    -- Touch updated_at so a slow run is not re-sent by the next tick.
    UPDATE public.captures SET updated_at = now() WHERE id = v_row.id;
    PERFORM public.cortex_invoke_function('process-capture', jsonb_build_object('capture_id', v_row.id));
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;

CREATE OR REPLACE FUNCTION public.cortex_expire_audio()
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count int;
BEGIN
  WITH expired AS (
    SELECT c.id, c.owner_id, c.audio_path
    FROM public.captures c
    LEFT JOIN public.settings s ON s.owner_id = c.owner_id
    WHERE c.audio_path IS NOT NULL
      AND (c.transcript IS NOT NULL OR c.status IN ('accepted', 'discarded'))
      AND c.created_at < now() - make_interval(days => coalesce(s.audio_retention_days, 30))
    FOR UPDATE OF c SKIP LOCKED
  ),
  queued AS (
    INSERT INTO public.cortex_storage_cleanup (owner_id, bucket, path)
    SELECT owner_id, 'audio', audio_path FROM expired
  )
  UPDATE public.captures c SET audio_path = NULL
  FROM expired e WHERE c.id = e.id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

-- Internal functions are never callable through PostgREST by users.
REVOKE ALL ON FUNCTION public.cortex_invoke_function(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cortex_retry_stuck_captures() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cortex_expire_audio() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_process_capture() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_embed_note() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_process_file() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cortex_invoke_function(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.cortex_retry_stuck_captures() TO service_role;
GRANT EXECUTE ON FUNCTION public.cortex_expire_audio() TO service_role;

REVOKE ALL ON FUNCTION public.search_notes(text, vector, text, boolean, text[], text[], int, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_notes(text, vector, text, boolean, text[], text[], int, uuid)
  TO authenticated, service_role;

DO $$
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE NOTICE 'cortex: cron schema missing, jobs not scheduled';
    RETURN;
  END IF;
  PERFORM cron.schedule('cortex-retry-captures', '*/5 * * * *', 'SELECT public.cortex_retry_stuck_captures()');
  PERFORM cron.schedule('cortex-expire-audio', '30 3 * * *', 'SELECT public.cortex_expire_audio()');
END $$;

-- ---------------------------------------------------------------------------
-- Storage buckets and per-user folder policies: objects live under `<auth.uid()>/...`.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  op text;
BEGIN
  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'cortex: storage schema missing, buckets not created';
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit)
  VALUES ('audio', 'audio', false, 26214400), ('files', 'files', false, 26214400)
  ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit;

  -- Default deny stays in force if policy creation is not permitted for this role.
  BEGIN
  FOREACH op IN ARRAY ARRAY['select', 'insert', 'update', 'delete'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', 'cortex_own_folder_' || op);
    IF op = 'insert' THEN
      EXECUTE format(
        'CREATE POLICY %I ON storage.objects FOR INSERT TO authenticated WITH CHECK (
           bucket_id IN (''audio'', ''files'')
           AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)',
        'cortex_own_folder_' || op);
    ELSE
      EXECUTE format(
        'CREATE POLICY %I ON storage.objects FOR %s TO authenticated USING (
           bucket_id IN (''audio'', ''files'')
           AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)',
        'cortex_own_folder_' || op, upper(op));
    END IF;
  END LOOP;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE WARNING 'cortex: cannot create storage.objects policies (%); add them as the storage owner', SQLERRM;
  END;
END $$;

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE NOTICE 'cortex: supabase_realtime publication missing, realtime not configured';
    RETURN;
  END IF;
  FOREACH t IN ARRAY ARRAY['captures', 'notes', 'promotions', 'projects', 'attachments'] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;
