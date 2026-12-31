-- Schema contract checks for 0001_init.sql, 0002_user_defaults.sql, 0003_security_hardening.sql,
-- 0007_done_and_reuse.sql, 0008_notes_trash.sql, 0009_search_vector_threshold.sql, 0011_secrets.sql,
-- 0012_search_and_chunks.sql and 0013_provider_api_keys.sql. Run as the database owner (postgres):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/verify_schema.sql
-- Everything runs in one transaction and is rolled back. Any failed check raises and aborts.

BEGIN;

SET LOCAL search_path = public, extensions;

-- Two users. auth.uid() reads request.jwt.claim.sub or request.jwt.claims depending on version.
CREATE TEMP TABLE t_users (name text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO t_users VALUES
  ('alice', 'a0000000-0000-4000-8000-00000000000a'),
  ('bob',   'b0000000-0000-4000-8000-00000000000b');
GRANT SELECT ON t_users TO authenticated;

CREATE TEMP TABLE t_vec (name text PRIMARY KEY, v vector(768) NOT NULL);
INSERT INTO t_vec
SELECT name, (SELECT array_agg(CASE WHEN i = axis THEN 1 ELSE 0 END)::real[]::vector(768)
              FROM generate_series(1, 768) AS i)
FROM (VALUES ('x', 1), ('y', 2), ('z', 3)) AS axes(name, axis);
GRANT SELECT ON t_vec TO authenticated;

CREATE FUNCTION pg_temp.act_as(p_name text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := (SELECT id FROM t_users WHERE name = p_name);
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_id, 'role', 'authenticated')::text, true);
END $$;

-- ---------------------------------------------------------------- alice's data
SELECT pg_temp.act_as('alice');
SET LOCAL ROLE authenticated;

INSERT INTO projects (key, aliases, title) VALUES
  ('cortex', ARRAY['github.com/inm1nd/cortex'], 'Cortex'),
  ('_shared', '{}', 'Shared'),
  ('other', '{}', 'Other');

INSERT INTO notes (project_key, slug, type, title, summary, body_md, tags, status, dedupe_key) VALUES
  ('cortex', 'pg-pooling', 'solution', 'Postgres connection pooling',
   'Use pgbouncer transaction mode for serverless functions', 'Pool connections with pgbouncer.',
   ARRAY['postgres', 'pooling'], 'active', NULL),
  ('cortex', 'vector-only', 'note', 'Unrelated heading', 'Nothing lexical here', 'Body text.',
   '{}', 'active', NULL),
  ('_shared', 'shared-rule', 'rule', 'Always pin dependency versions', 'Pinned versions keep builds reproducible',
   'Pin exact versions.', ARRAY['deps'], 'active', NULL),
  ('other', 'other-pooling', 'solution', 'Postgres pooling elsewhere', 'Pooling notes for another project',
   'Other project.', '{}', 'active', NULL),
  ('cortex', 'archived', 'note', 'Postgres connection pooling archived', 'Old', 'Old.', '{}', 'archived', NULL);

UPDATE notes SET embedding = (SELECT v FROM t_vec WHERE name = 'x') WHERE slug = 'vector-only';
UPDATE notes SET embedding = (SELECT v FROM t_vec WHERE name = 'y') WHERE slug = 'pg-pooling';

INSERT INTO captures (client_id, source, kind, raw_text)
VALUES ('c0000000-0000-4000-8000-000000000001', 'android', 'text', 'idea: try pg_cron retries');

-- ---------------------------------------------------------------- bob's data
SELECT pg_temp.act_as('bob');

INSERT INTO projects (key, title) VALUES ('cortex', 'Bob Cortex');
INSERT INTO notes (project_key, slug, type, title, summary, body_md, status)
VALUES ('cortex', 'pg-pooling', 'solution', 'Postgres connection pooling (bob)', 'Bob copy', 'Bob.', 'active');

-- ---------------------------------------------------------------- RLS isolation
DO $$
DECLARE
  v_alice uuid := (SELECT id FROM t_users WHERE name = 'alice');
  v_alice_note uuid;
  v_count int;
BEGIN
  ASSERT (SELECT count(*) FROM notes) = 1, 'bob must see only his own note';
  ASSERT (SELECT count(*) FROM projects) = 1, 'bob must see only his own project';
  ASSERT (SELECT count(*) FROM captures) = 0, 'bob must not see alice captures';

  UPDATE notes SET title = 'hijack' WHERE owner_id = v_alice;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  ASSERT v_count = 0, 'bob must not update alice notes';

  BEGIN
    INSERT INTO notes (owner_id, slug, type, title) VALUES (v_alice, 'forged', 'note', 'forged');
    RAISE EXCEPTION 'insert with a foreign owner_id must fail';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM count(*) FROM cortex_internal_config;
    RAISE EXCEPTION 'cortex_internal_config must not be readable by authenticated';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM cortex_invoke_function('embed', '{}'::jsonb);
    RAISE EXCEPTION 'cortex_invoke_function must not be executable by authenticated';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  ASSERT (SELECT count(*) FROM search_notes('postgres pooling', NULL, '*')) = 1,
    'search_notes must only return the caller''s notes';
END $$;

RESET ROLE;
SELECT pg_temp.act_as('bob');
DO $$
DECLARE
  v_alice_note uuid := (SELECT id FROM notes WHERE slug = 'pg-pooling'
                         AND owner_id = (SELECT id FROM t_users WHERE name = 'alice'));
  v_bob_note uuid := (SELECT id FROM notes WHERE owner_id = (SELECT id FROM t_users WHERE name = 'bob'));
BEGIN
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO links (from_id, to_id, kind) VALUES (v_bob_note, v_alice_note, 'relates');
    RAISE EXCEPTION 'cross-owner link must fail';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RESET ROLE;
END $$;

-- ---------------------------------------------------------------- search_notes ranking (alice)
SELECT pg_temp.act_as('alice');
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_first text;
  v_slugs text[];
BEGIN
  -- Lexical + trigram + vector agree on pg-pooling, so RRF must put it first.
  SELECT slug INTO v_first
  FROM search_notes('postgres connection pooling', (SELECT v FROM t_vec WHERE name = 'y'), 'cortex')
  LIMIT 1;
  ASSERT v_first = 'pg-pooling', format('expected pg-pooling first, got %s', v_first);

  -- Project alias resolves to `cortex`; `_shared` is included, `other` and archived are not.
  SELECT array_agg(slug ORDER BY slug) INTO v_slugs
  FROM search_notes('pooling OR versions', NULL, 'github.com/inm1nd/cortex');
  ASSERT v_slugs = ARRAY['pg-pooling', 'shared-rule'], format('alias scope returned %s', v_slugs);

  SELECT array_agg(slug ORDER BY slug) INTO v_slugs
  FROM search_notes('pooling OR versions', NULL, 'cortex', false);
  ASSERT v_slugs = ARRAY['pg-pooling'], format('include_shared=false returned %s', v_slugs);

  SELECT array_agg(slug ORDER BY slug) INTO v_slugs FROM search_notes('postgres pooling', NULL, '*');
  ASSERT v_slugs = ARRAY['other-pooling', 'pg-pooling'], format('wildcard scope returned %s', v_slugs);

  SELECT array_agg(slug ORDER BY slug) INTO v_slugs
  FROM search_notes('postgres pooling', NULL, '*', true, NULL, ARRAY['archived']);
  ASSERT v_slugs = ARRAY['archived'], format('status filter returned %s', v_slugs);

  -- Vector-only query returns the nearest note first.
  SELECT slug INTO v_first FROM search_notes('', (SELECT v FROM t_vec WHERE name = 'x'), 'cortex') LIMIT 1;
  ASSERT v_first = 'vector-only', format('vector search returned %s first', v_first);

  -- 0009, 0012: an embedding orthogonal to every note (cosine distance 1 > 0.37) ranks nothing.
  ASSERT (SELECT count(*) FROM search_notes('', (SELECT v FROM t_vec WHERE name = 'z'), 'cortex')) = 0,
    'vector branch must drop notes beyond the cosine distance threshold';

  -- Trigram tolerates a typo the full-text branch cannot match.
  SELECT slug INTO v_first FROM search_notes('conection poolin', NULL, 'cortex') LIMIT 1;
  ASSERT v_first = 'pg-pooling', format('trigram search returned %s first', v_first);
END $$;

-- ---------------------------------------------------------------- dedupe_key NULLS DISTINCT upsert
DO $$
BEGIN
  INSERT INTO notes (slug, type, title, dedupe_key) VALUES ('null-a', 'note', 'A', NULL), ('null-b', 'note', 'B', NULL);
  INSERT INTO notes (slug, type, title, dedupe_key) VALUES ('dk', 'snippet', 'First', 'repo:file.ts#fn')
  ON CONFLICT (owner_id, dedupe_key) DO UPDATE SET title = EXCLUDED.title;
  INSERT INTO notes (slug, type, title, dedupe_key) VALUES ('dk', 'snippet', 'Second', 'repo:file.ts#fn')
  ON CONFLICT (owner_id, dedupe_key) DO UPDATE SET title = EXCLUDED.title;
  ASSERT (SELECT count(*) FROM notes WHERE dedupe_key = 'repo:file.ts#fn') = 1, 'dedupe upsert duplicated';
  ASSERT (SELECT title FROM notes WHERE dedupe_key = 'repo:file.ts#fn') = 'Second', 'dedupe upsert did not update';
  ASSERT (SELECT count(*) FROM notes WHERE slug IN ('null-a', 'null-b')) = 2, 'NULL dedupe keys must not collide';

  BEGIN
    INSERT INTO notes (project_key, slug, type, title) VALUES ('cortex', 'pg-pooling', 'note', 'Duplicate slug');
    RAISE EXCEPTION 'duplicate (project, slug) must fail';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO notes (slug, type, title) VALUES ('unassigned-slug', 'note', 'U');
  BEGIN
    INSERT INTO notes (slug, type, title) VALUES ('unassigned-slug', 'note', 'U2');
    RAISE EXCEPTION 'duplicate unassigned slug must fail';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------- size limits
DO $$
BEGIN
  INSERT INTO notes (slug, type, title, body_md) VALUES ('max-body', 'note', 'Max', repeat('a', 6000));
  ASSERT (SELECT token_estimate FROM notes WHERE slug = 'max-body') = 1500, 'token_estimate must be ceil(bytes/4)';

  BEGIN
    INSERT INTO notes (slug, type, title, body_md) VALUES ('too-big', 'note', 'Big', repeat('a', 6001));
    RAISE EXCEPTION '6001-byte body must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    -- 3001 Cyrillic chars = 6002 bytes: the limit is bytes, not characters.
    INSERT INTO notes (slug, type, title, body_md) VALUES ('too-big-ru', 'note', 'Big', repeat('я', 3001));
    RAISE EXCEPTION '6002-byte Cyrillic body must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO attachments (note_id, storage_path, filename, mime, bytes, status)
  SELECT id, auth.uid()::text || '/max.pdf', 'max.pdf', 'application/pdf', 26214400, 'ready' FROM notes WHERE slug = 'max-body';

  BEGIN
    INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (auth.uid()::text || '/big.pdf', 'big.pdf', 'application/pdf', 26214401);
    RAISE EXCEPTION '25 MB + 1 attachment must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (auth.uid()::text || '/empty.txt', 'empty.txt', 'text/plain', 0);
    RAISE EXCEPTION 'empty attachment must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------- versioning
DO $$
DECLARE
  v_id uuid := (SELECT id FROM notes WHERE slug = 'pg-pooling');
  v_hash text := (SELECT content_hash FROM notes WHERE slug = 'pg-pooling');
  v_count int;
BEGIN
  ASSERT (SELECT version FROM notes WHERE id = v_id) = 1, 'new note must start at version 1';
  ASSERT v_hash = encode(digest('Postgres connection pooling' || E'\n'
    || 'Use pgbouncer transaction mode for serverless functions' || E'\n'
    || 'Pool connections with pgbouncer.', 'sha256'), 'hex'), 'content_hash must be sha256 of title/summary/body';

  UPDATE notes SET body_md = 'Pool connections with pgbouncer or supavisor.' WHERE id = v_id AND version = 1;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  ASSERT v_count = 1, 'update at expected version must apply';
  ASSERT (SELECT version FROM notes WHERE id = v_id) = 2, 'content update must bump version';
  ASSERT (SELECT content_hash FROM notes WHERE id = v_id) <> v_hash, 'content update must refresh content_hash';
  ASSERT (SELECT embedding IS NULL FROM notes WHERE id = v_id), 'content update must clear the stale embedding';

  UPDATE notes SET body_md = 'lost update' WHERE id = v_id AND version = 1;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  ASSERT v_count = 0, 'update at a stale version must not apply';

  UPDATE notes SET embedding = (SELECT v FROM t_vec WHERE name = 'z') WHERE id = v_id;
  ASSERT (SELECT version FROM notes WHERE id = v_id) = 2, 'embedding write must not bump version';

  UPDATE notes SET version = 99, tags = ARRAY['x'] WHERE id = v_id;
  ASSERT (SELECT version FROM notes WHERE id = v_id) = 3, 'callers cannot set version directly';

  UPDATE notes SET reuse_status = 'none' WHERE id = v_id;
  ASSERT (SELECT version FROM notes WHERE id = v_id) = 4, 'reuse_status change must bump version';
  UPDATE notes SET reuse_status = NULL WHERE id = v_id;
  BEGIN
    UPDATE notes SET reuse_status = 'maybe' WHERE id = v_id;
    RAISE EXCEPTION 'invalid reuse_status must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------- done lifecycle (0007)
DO $$
DECLARE
  v_id uuid;
  v_promo uuid;
BEGIN
  INSERT INTO tandem_environments (environment_key, label) VALUES ('verify-env', 'Verify env');
  INSERT INTO notes (project_key, slug, type, title, status)
  VALUES ('cortex', 'done-task', 'task', 'Ship the done lifecycle', 'active') RETURNING id INTO v_id;
  INSERT INTO promotions (note_id, environment_key, project_key, status, card_status)
  VALUES (v_id, 'verify-env', 'cortex', 'created', 'inProgress') RETURNING id INTO v_promo;
  ASSERT (SELECT status = 'active' AND reuse_status IS NULL FROM notes WHERE id = v_id),
    'an open card must not touch the note';

  UPDATE promotions SET card_status = 'cancelled' WHERE id = v_promo;
  ASSERT (SELECT status FROM notes WHERE id = v_id) = 'active', 'a cancelled card must not change note status';

  UPDATE promotions SET card_status = 'completed' WHERE id = v_promo;
  ASSERT (SELECT status = 'done' AND reuse_status = 'unassessed' FROM notes WHERE id = v_id),
    'a completed card must mark the note done / unassessed';

  UPDATE notes SET reuse_status = 'proven' WHERE id = v_id;
  UPDATE promotions SET card_status = 'done' WHERE id = v_promo;
  ASSERT (SELECT reuse_status FROM notes WHERE id = v_id) = 'proven', 'a re-finished card must keep reuse_status';

  UPDATE notes SET status = 'archived', reuse_status = NULL WHERE id = v_id;
  UPDATE promotions SET card_status = 'completed' WHERE id = v_promo;
  ASSERT (SELECT status = 'archived' AND reuse_status IS NULL FROM notes WHERE id = v_id),
    'a finished card must not revive an archived note';

  UPDATE notes SET status = 'done' WHERE id = v_id;
  ASSERT NOT EXISTS (SELECT 1 FROM search_notes('lifecycle', NULL, 'cortex') WHERE id = v_id),
    'search_notes must skip done notes by default';
  ASSERT EXISTS (SELECT 1 FROM search_notes('lifecycle', NULL, 'cortex', true, NULL, ARRAY['done']) WHERE id = v_id),
    'search_notes must return done notes when asked';
END $$;

-- ---------------------------------------------------------------- captures, links, settings, FKs
DO $$
DECLARE
  v_a uuid := (SELECT id FROM notes WHERE slug = 'pg-pooling');
  v_b uuid := (SELECT id FROM notes WHERE slug = 'shared-rule');
BEGIN
  INSERT INTO captures (client_id, source, kind, raw_text)
  VALUES ('c0000000-0000-4000-8000-000000000001', 'android', 'text', 'resend')
  ON CONFLICT (owner_id, client_id) DO NOTHING;
  ASSERT (SELECT count(*) FROM captures) = 1, 'client_id resend must be idempotent';

  BEGIN
    INSERT INTO captures (client_id, source, kind) VALUES (gen_random_uuid(), 'mac', 'text');
    RAISE EXCEPTION 'text capture without raw_text must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO links (from_id, to_id, kind, created_by) VALUES (v_a, v_b, 'relates', 'llm');
  BEGIN
    INSERT INTO links (from_id, to_id, kind) VALUES (v_a, v_a, 'relates');
    RAISE EXCEPTION 'self link must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO settings DEFAULT VALUES;
  ASSERT (SELECT triage_provider = 'anthropic' AND triage_model = 'claude-opus-5-5' AND triage_effort = 'low'
                 AND transcribe_model = 'gemini-3.5-flash' AND embed_model = 'gemini-embedding-001'
                 AND audio_retention_days = 30 AND NOT multi_speaker FROM settings), 'settings defaults drifted';

  DELETE FROM projects WHERE key = 'other';
  ASSERT (SELECT project_key IS NULL AND owner_id = auth.uid() FROM notes WHERE slug = 'other-pooling'),
    'deleting a project must unassign its notes and keep owner_id';
END $$;

-- ---------------------------------------------------------------- trash (0008)
DO $$
DECLARE
  v_id uuid := (SELECT id FROM notes WHERE slug = 'pg-pooling');
  v_before notes;
  v_slugs text[];
BEGIN
  SELECT * INTO v_before FROM notes WHERE id = v_id;
  UPDATE notes SET deleted_at = now() WHERE id = v_id;
  ASSERT (SELECT version = v_before.version AND updated_at = v_before.updated_at FROM notes WHERE id = v_id),
    'trashing must not bump version or updated_at';
  SELECT array_agg(slug ORDER BY slug) INTO v_slugs FROM search_notes('postgres pooling', NULL, '*');
  ASSERT v_slugs = ARRAY['other-pooling'], format('search_notes must skip trashed notes, got %s', v_slugs);

  UPDATE notes SET deleted_at = NULL WHERE id = v_id;
  SELECT array_agg(slug ORDER BY slug) INTO v_slugs FROM search_notes('postgres pooling', NULL, '*');
  ASSERT v_slugs = ARRAY['other-pooling', 'pg-pooling'], format('restored note must be searchable again, got %s', v_slugs);

  -- Delete forever only touches notes already in Trash.
  ASSERT cortex_delete_notes_forever(ARRAY[v_id]) = 0, 'delete forever must skip live notes';
  UPDATE notes SET deleted_at = now() WHERE slug = 'max-body';
  ASSERT cortex_delete_notes_forever(ARRAY[(SELECT id FROM notes WHERE slug = 'max-body'), v_id]) = 1,
    'delete forever must delete the trashed note only';
  ASSERT NOT EXISTS (SELECT 1 FROM notes WHERE slug = 'max-body'), 'deleted note must be gone';
  ASSERT NOT EXISTS (SELECT 1 FROM attachments WHERE filename = 'max.pdf'), 'attachments must cascade';
  ASSERT EXISTS (SELECT 1 FROM notes WHERE id = v_id), 'live note must survive delete forever';
END $$;

RESET ROLE;

DO $$
DECLARE
  v_alice uuid := (SELECT id FROM t_users WHERE name = 'alice');
  v_trashed uuid := (SELECT id FROM notes WHERE owner_id = v_alice AND slug = 'vector-only');
BEGIN
  ASSERT EXISTS (SELECT 1 FROM cortex_storage_cleanup WHERE owner_id = v_alice AND bucket = 'files'
                   AND path = v_alice::text || '/max.pdf'), 'deleted attachment file must be queued for cleanup';

  -- Bob cannot delete alice's trashed note through the RPC.
  UPDATE notes SET deleted_at = now() WHERE id = v_trashed;
  PERFORM pg_temp.act_as('bob');
  SET LOCAL ROLE authenticated;
  ASSERT cortex_delete_notes_forever(ARRAY[v_trashed]) = 0,
    'delete forever must not see other users notes';
  RESET ROLE;
  ASSERT EXISTS (SELECT 1 FROM notes WHERE id = v_trashed), 'alice trashed note must survive bob';

  -- Purge removes notes trashed more than 30 days ago, keeps younger trash and live notes.
  UPDATE notes SET deleted_at = now() - interval '31 days' WHERE id = v_trashed;
  UPDATE notes SET deleted_at = now() - interval '29 days' WHERE owner_id = v_alice AND slug = 'shared-rule';
  ASSERT cortex_purge_trash() = 1, 'purge must delete exactly the expired note';
  ASSERT NOT EXISTS (SELECT 1 FROM notes WHERE id = v_trashed), 'expired trash must be purged';
  ASSERT EXISTS (SELECT 1 FROM notes WHERE owner_id = v_alice AND slug = 'shared-rule'), 'young trash must stay';
END $$;

RESET ROLE;

-- Webhooks are skipped when functions_base_url is not configured.
DO $$
BEGIN
  DELETE FROM cortex_internal_config WHERE key = 'functions_base_url';
  ASSERT cortex_invoke_function('embed', '{}'::jsonb) IS NULL, 'webhook must be skipped without functions_base_url';
  ASSERT cortex_retry_stuck_captures() = 0, 'retry job must be a no-op without functions_base_url';
END $$;

-- New auth users get settings + `_shared`; ensure_user_defaults() is idempotent and owner-scoped.
INSERT INTO auth.users (id, aud, role, email)
VALUES ('c0000000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', 'carol@verify.invalid');
INSERT INTO t_users VALUES ('carol', 'c0000000-0000-4000-8000-00000000000c');
SELECT pg_temp.act_as('carol');
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM settings) = 1, 'auth user trigger must create settings';
  ASSERT (SELECT title = 'Shared' AND summary = 'Cross-project reusable knowledge' FROM projects WHERE key = '_shared'),
    'auth user trigger must create the _shared project';
  PERFORM ensure_user_defaults();
  PERFORM ensure_user_defaults();
  ASSERT (SELECT count(*) FROM projects) = 1 AND (SELECT count(*) FROM settings) = 1,
    'ensure_user_defaults must be idempotent';
END $$;
RESET ROLE;
DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM ensure_user_defaults();
  RAISE EXCEPTION 'ensure_user_defaults without a user must fail';
EXCEPTION WHEN invalid_authorization_specification THEN NULL;
END $$;

-- ---------------------------------------------------------------- secrets (0011)
SELECT pg_temp.act_as('alice');
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_nonce text := repeat('n', 16);
BEGIN
  BEGIN
    INSERT INTO secrets (id, name, kind, ciphertext, nonce, crypto_version) VALUES (v_id, 'early', 'value', 'x', v_nonce, 1);
    RAISE EXCEPTION 'a secret without a vault must fail';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  INSERT INTO secret_vaults (key_check, nonce, crypto_version) VALUES ('check', v_nonce, 1);
  BEGIN
    INSERT INTO secret_vaults (key_check, nonce, crypto_version) VALUES ('other key', v_nonce, 1);
    RAISE EXCEPTION 'a second vault must fail';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  INSERT INTO secrets (id, name, project_key, kind, env_names, ciphertext, nonce, crypto_version)
  VALUES (v_id, 'zebra-credential', 'cortex', 'env', ARRAY['ZEBRA_URL'], 'sealed', v_nonce, 1);
  ASSERT (SELECT NOT agent_access FROM secrets WHERE id = v_id), 'agent_access must default to false';
  BEGIN
    INSERT INTO secrets (id, name, kind, ciphertext, nonce, crypto_version)
    VALUES (gen_random_uuid(), 'zebra-credential', 'value', 'x', v_nonce, 1);
    RAISE EXCEPTION 'duplicate secret name must fail';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO secrets (id, name, kind, ciphertext, nonce, crypto_version)
    VALUES (gen_random_uuid(), 'Not A Slug', 'value', 'x', v_nonce, 1);
    RAISE EXCEPTION 'a secret name that is not a slug must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE secrets SET agent_access = true WHERE id = v_id;

  INSERT INTO secret_access_log (secret_id, secret_name, action, client) VALUES (v_id, 'zebra-credential', 'run', 'cli@test');
  ASSERT (SELECT owner_id = auth.uid() AND created_at = now() FROM secret_access_log WHERE secret_id = v_id),
    'the server must stamp log rows';

  ASSERT (SELECT count(*) FROM search_notes('zebra-credential', NULL, '*', true, NULL, NULL, 100)) = 0
     AND (SELECT count(*) FROM search_notes('ZEBRA_URL', NULL, '*', true, NULL, NULL, 100)) = 0,
    'secrets must stay out of search_notes';

  DELETE FROM projects WHERE key = 'cortex';
  ASSERT (SELECT project_key IS NULL FROM secrets WHERE id = v_id), 'deleting a project must keep its secrets';
  DELETE FROM secrets WHERE id = v_id;
  ASSERT (SELECT count(*) FROM secret_access_log WHERE secret_id = v_id) = 1, 'the log must outlive the secret';
END $$;
RESET ROLE;

DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE schemaname = 'public' AND tablename LIKE 'secret%'),
    'secret tables must not be published to realtime';
  ASSERT (SELECT array_agg(tgname::text) FROM pg_trigger WHERE NOT tgisinternal
            AND tgrelid IN ('secrets'::regclass, 'secret_vaults'::regclass, 'secret_access_log'::regclass))
         = ARRAY['set_updated_at'], 'secret tables must have no trigger but set_updated_at';
END $$;

-- ---------------------------------------------------------------- search and chunks (0012)
SELECT pg_temp.act_as('alice');
-- A unit vector at the given cosine distance from axis `x`, leaning towards axis 100.
CREATE FUNCTION pg_temp.at_distance(d double precision) RETURNS extensions.vector LANGUAGE sql AS $$
  SELECT array_agg(CASE i WHEN 1 THEN 1 - d WHEN 100 THEN sqrt(1 - (1 - d) ^ 2) ELSE 0 END ORDER BY i)::real[]::extensions.vector(768)
  FROM generate_series(1, 768) AS i
$$;
INSERT INTO notes (project_key, slug, type, title, body_md, status, embedding) VALUES
  ('_shared', 'near', 'note', 'Near', 'b', 'active', pg_temp.at_distance(0.20)),
  ('_shared', 'near-too', 'note', 'Near too', 'b', 'active', pg_temp.at_distance(0.27)),
  ('_shared', 'behind', 'note', 'Behind', 'b', 'active', pg_temp.at_distance(0.30)),
  ('_shared', 'has-file', 'note', 'Holder', 'b', 'active', pg_temp.at_distance(0.90)),
  ('_shared', 'empty', 'note', 'Untitled', '', 'active', pg_temp.at_distance(0.10)),
  ('_shared', 'title-only', 'note', 'Quokka', '', 'active', NULL);
INSERT INTO attachments (note_id, storage_path, filename, mime, bytes, status, summary, extracted_text)
SELECT id, auth.uid()::text || '/long.md', 'long.md', 'text/markdown', 10, 'ready', 'Long file', 'text' FROM notes WHERE slug = 'has-file';

DO $$
DECLARE
  v_x vector(768) := (SELECT v FROM t_vec WHERE name = 'x');
  v_file uuid := (SELECT id FROM attachments WHERE filename = 'long.md');
  v_kept uuid;
  v_slugs text[];
BEGIN
  SELECT array_agg(slug ORDER BY score DESC) INTO v_slugs FROM search_notes('', v_x, '_shared');
  ASSERT v_slugs = ARRAY['near', 'near-too'], format('vector cut-offs returned %s', v_slugs);

  -- Sync writes chunks for the attachment owner; unchanged chunks keep id and embedding.
  PERFORM cortex_sync_attachment_chunks(v_file, ARRAY['alpha wombat', 'beta', 'gamma']);
  ASSERT (SELECT array_agg(content ORDER BY chunk_index) = ARRAY['alpha wombat', 'beta', 'gamma']
                 AND bool_and(owner_id = auth.uid()) FROM attachment_chunks WHERE attachment_id = v_file), 'chunks not stored';
  UPDATE attachment_chunks SET embedding = pg_temp.at_distance(0.15) WHERE attachment_id = v_file AND chunk_index = 0
    RETURNING id INTO v_kept;
  UPDATE attachment_chunks SET embedding = pg_temp.at_distance(0.95) WHERE attachment_id = v_file AND chunk_index = 1;
  PERFORM cortex_sync_attachment_chunks(v_file, ARRAY['alpha wombat', 'delta']);
  ASSERT (SELECT array_agg(content ORDER BY chunk_index) = ARRAY['alpha wombat', 'delta']
                 AND count(embedding) = 1 AND bool_or(id = v_kept) FROM attachment_chunks WHERE attachment_id = v_file),
    'sync must keep unchanged chunks and replace the rest';

  -- The parent note takes the distance of its best chunk, and chunk text matches full text.
  SELECT array_agg(slug ORDER BY score DESC) INTO v_slugs FROM search_notes('', v_x, '_shared');
  ASSERT v_slugs = ARRAY['has-file', 'near'], format('chunk vector search returned %s', v_slugs);
  SELECT array_agg(slug) INTO v_slugs FROM search_notes('wombat', NULL, '_shared');
  ASSERT v_slugs = ARRAY['has-file'], format('chunk full-text search returned %s', v_slugs);

  -- Nobody wrote in `empty`; a title or a file makes a note searchable.
  ASSERT NOT EXISTS (SELECT 1 FROM search_notes('untitled', NULL, '_shared') WHERE slug = 'empty'), 'empty note found';
  ASSERT EXISTS (SELECT 1 FROM search_notes('quokka', NULL, '_shared') WHERE slug = 'title-only'), 'title-only note lost';
  UPDATE attachments SET note_id = (SELECT id FROM notes WHERE slug = 'empty') WHERE id = v_file;
  SELECT array_agg(slug) INTO v_slugs FROM search_notes('wombat', NULL, '_shared');
  ASSERT v_slugs = ARRAY['empty'], format('file on an untitled note returned %s', v_slugs);

  -- New text drops the old chunks even if the webhook is lost; deleting the file cascades.
  UPDATE attachments SET extracted_text = 'other' WHERE id = v_file;
  ASSERT NOT EXISTS (SELECT 1 FROM attachment_chunks WHERE attachment_id = v_file), 'stale chunks must go';
  PERFORM cortex_sync_attachment_chunks(v_file, ARRAY['other']);
  DELETE FROM attachments WHERE id = v_file;
  ASSERT NOT EXISTS (SELECT 1 FROM attachment_chunks WHERE attachment_id = v_file), 'chunks must cascade';
END $$;

-- Retry jobs. Nothing is sent: pg_net requests roll back with the transaction. The old updated_at puts these
-- rows ahead of real ones.
DO $$
BEGIN
  ASSERT cortex_retry_attachments() = 0 AND cortex_retry_embeddings() = 0, 'retry jobs must be no-ops without functions_base_url';
  INSERT INTO cortex_internal_config (key, value) VALUES ('functions_base_url', 'http://verify.invalid');
END $$;
INSERT INTO attachments (storage_path, filename, mime, bytes, status, error, extracted_text, retry_count, updated_at)
SELECT auth.uid()::text || '/' || name, name, 'image/png', 1, status, error, text, retries, at
FROM (VALUES
  ('retry-failed', 'failed', 'overloaded', NULL, 0, '2000-01-01'::timestamptz),
  ('retry-stuck', 'processing', NULL, NULL, 0, '2000-01-01'),
  ('retry-no-text', 'ready', NULL, NULL, 0, '2000-01-01'),
  ('keep-unsupported', 'failed', 'unsupported file type application/zip', NULL, 0, '2000-01-01'),
  ('keep-exhausted', 'failed', 'overloaded', NULL, 5, '2000-01-01'),
  ('keep-backoff', 'failed', 'overloaded', NULL, 2, now() - interval '30 minutes'),
  ('keep-done', 'ready', NULL, '', 0, '2000-01-01')
) AS f(name, status, error, text, retries, at);
DO $$
DECLARE
  v_names text[];
BEGIN
  PERFORM cortex_retry_attachments();
  SELECT array_agg(filename ORDER BY filename) INTO v_names FROM attachments
   WHERE owner_id = auth.uid() AND filename ~ '^(retry|keep)-' AND status = 'queued' AND retry_count = 1;
  ASSERT v_names = ARRAY['retry-failed', 'retry-no-text', 'retry-stuck'], format('retried %s', v_names);
  INSERT INTO notes (slug, type, title, updated_at) VALUES ('no-embedding', 'note', 'No embedding', '2000-01-01');
  ASSERT cortex_retry_embeddings() >= 1, 'a note without an embedding must be retried';
END $$;

-- ---------------------------------------------------------------- provider API keys (0013)
DO $$
DECLARE
  v_owner uuid := gen_random_uuid();
  v_insert text := 'INSERT INTO provider_api_keys (owner_id, provider, ciphertext, nonce, hint) VALUES (%L, %L, %L, %L, %L)';
  v_nonce text := repeat('n', 16);
  v_bad text;
BEGIN
  INSERT INTO auth.users (id, aud, role, email) VALUES (v_owner, 'authenticated', 'authenticated', 'keys@example.com');
  EXECUTE format(v_insert, v_owner, 'openai', 'sealed', v_nonce, 'ab12');
  UPDATE provider_api_keys SET updated_at = '2000-01-01' WHERE owner_id = v_owner;
  ASSERT (SELECT updated_at = now() FROM provider_api_keys WHERE owner_id = v_owner), 'updates must stamp updated_at';
  BEGIN
    EXECUTE format(v_insert, v_owner, 'openai', 'sealed', v_nonce, 'cd34');
    RAISE EXCEPTION 'a second key for the same provider must fail';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- Unknown provider, oversized ciphertext, wrong nonce size, a hint that shows more than four characters.
  FOREACH v_bad IN ARRAY ARRAY[
    format(v_insert, v_owner, 'mistral', 'sealed', v_nonce, 'ab12'),
    format(v_insert, v_owner, 'gemini', repeat('c', 1001), v_nonce, 'ab12'),
    format(v_insert, v_owner, 'gemini', 'sealed', 'short', 'ab12'),
    format(v_insert, v_owner, 'gemini', 'sealed', v_nonce, 'sk-ab12')
  ] LOOP
    BEGIN
      EXECUTE v_bad;
      RAISE EXCEPTION 'must violate a check: %', left(v_bad, 200);
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  ASSERT NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE schemaname = 'public' AND tablename = 'provider_api_keys'),
    'provider keys must not be published to realtime';
  DELETE FROM auth.users WHERE id = v_owner;
  ASSERT NOT EXISTS (SELECT 1 FROM provider_api_keys WHERE owner_id = v_owner), 'keys must go with their user';
END $$;

SELECT 'verify_schema: all checks passed' AS result;

ROLLBACK;
