-- Adversarial security checks for 0001–0003, 0008 and 0011–0013. Run as the database owner (postgres):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/verify_security.sql
-- Everything runs in one transaction and is rolled back, so no rows or users are left behind.
-- Any failed check raises and aborts.

BEGIN;

SET LOCAL search_path = public, extensions;

-- ---------------------------------------------------------------- harness
CREATE TEMP TABLE t_ids (name text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO t_ids VALUES
  ('alice', 'a1000000-0000-4000-8000-0000000000a1'),
  ('bob',   'b1000000-0000-4000-8000-0000000000b1');
GRANT SELECT, INSERT, UPDATE ON t_ids TO authenticated, anon, service_role;

CREATE FUNCTION pg_temp.uid(p_name text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM t_ids WHERE name = p_name
$$;

CREATE FUNCTION pg_temp.pass() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('verify.checks',
    (coalesce(nullif(current_setting('verify.checks', true), ''), '0')::int + 1)::text, true)
$$;

-- Sets the JWT claims auth.uid() reads, then switches role. p_name NULL clears the claims.
CREATE FUNCTION pg_temp.act_as(p_name text, p_role text DEFAULT 'authenticated') RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := pg_temp.uid(p_name);
BEGIN
  PERFORM set_config('request.jwt.claim.sub', coalesce(v_id::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN v_id IS NULL THEN json_build_object('role', p_role)::text
         ELSE json_build_object('sub', v_id, 'role', p_role)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
END $$;

-- The statement must fail with one of the given SQLSTATEs.
CREATE FUNCTION pg_temp.expect_error(p_label text, p_sql text, p_states text[]) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = ANY (p_states) THEN
      PERFORM pg_temp.pass();
      RETURN;
    END IF;
    RAISE EXCEPTION '%: expected SQLSTATE %, got % (%)', p_label, p_states, SQLSTATE, SQLERRM;
  END;
  RAISE EXCEPTION '%: expected an error, but the statement succeeded', p_label;
END $$;

-- A SELECT count(*) / UPDATE / DELETE must report exactly p_expected rows.
CREATE FUNCTION pg_temp.expect_rows(p_label text, p_sql text, p_expected bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_count bigint;
BEGIN
  IF p_sql ~* '^\s*select' THEN
    EXECUTE p_sql INTO v_count;
  ELSE
    EXECUTE p_sql;
    GET DIAGNOSTICS v_count = ROW_COUNT;
  END IF;
  IF v_count IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION '%: expected % rows, got %', p_label, p_expected, v_count;
  END IF;
  PERFORM pg_temp.pass();
END $$;

CREATE FUNCTION pg_temp.expect_ok(p_label text, p_sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  PERFORM pg_temp.pass();
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION '%: expected success, got % (%)', p_label, SQLSTATE, SQLERRM;
END $$;

-- ---------------------------------------------------------------- alice owns one row in every table
SELECT pg_temp.act_as('alice');

INSERT INTO settings DEFAULT VALUES;
INSERT INTO projects (key, title) VALUES ('alice-proj', 'Alice project');
INSERT INTO tandem_environments (environment_key, label) VALUES ('alice-env', 'Alice env');
INSERT INTO project_environments (project_key, environment_key) VALUES ('alice-proj', 'alice-env');
INSERT INTO captures (client_id, source, kind, raw_text)
VALUES ('c1000000-0000-4000-8000-000000000001', 'android', 'text', 'alice secret capture');
INSERT INTO notes (project_key, slug, type, title, summary, body_md, status)
VALUES ('alice-proj', 'alice-secret', 'solution', 'Alice secret solution', 'Top secret', 'Alice body', 'active'),
       ('alice-proj', 'alice-other', 'note', 'Alice other', 'Other', 'Other body', 'active');
INSERT INTO links (from_id, to_id, kind)
SELECT a.id, b.id, 'relates' FROM notes a, notes b WHERE a.slug = 'alice-secret' AND b.slug = 'alice-other';
INSERT INTO attachments (note_id, storage_path, filename, mime, bytes, status)
SELECT id, auth.uid()::text || '/a1-secret.pdf', 'secret.pdf', 'application/pdf', 100, 'ready'
FROM notes WHERE slug = 'alice-secret';
INSERT INTO promotions (note_id, environment_key, project_key)
SELECT id, 'alice-env', 'alice-proj' FROM notes WHERE slug = 'alice-secret';
INSERT INTO secret_vaults (key_check, nonce, crypto_version) VALUES ('alice check', repeat('n', 16), 1);
INSERT INTO secrets (id, name, kind, ciphertext, nonce, crypto_version)
VALUES ('d1000000-0000-4000-8000-0000000000d1', 'alice-key', 'value', 'alice sealed', repeat('n', 16), 1);
INSERT INTO secret_access_log (secret_id, secret_name, action, client)
VALUES ('d1000000-0000-4000-8000-0000000000d1', 'alice-key', 'create', 'cli@alice');

RESET ROLE;
INSERT INTO t_ids
SELECT 'alice_note', id FROM notes WHERE slug = 'alice-secret'
UNION ALL SELECT 'alice_capture', id FROM captures WHERE raw_text = 'alice secret capture'
UNION ALL SELECT 'alice_attachment', id FROM attachments WHERE filename = 'secret.pdf'
UNION ALL SELECT 'alice_promotion', id FROM promotions WHERE environment_key = 'alice-env';

-- ---------------------------------------------------------------- 1. cross-tenant CRUD (bob vs alice)
SELECT pg_temp.act_as('bob');
INSERT INTO notes (slug, type, title, body_md, status) VALUES ('bob-note', 'note', 'Bob note', 'Bob body', 'active');
INSERT INTO tandem_environments (environment_key) VALUES ('bob-env');

DO $$
DECLARE
  t text;
  v_alice uuid := pg_temp.uid('alice');
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'projects', 'tandem_environments', 'project_environments', 'captures', 'notes',
    'attachments', 'links', 'promotions', 'settings'
  ] LOOP
    PERFORM pg_temp.expect_rows(format('bob SELECT %s of alice', t),
      format('SELECT count(*) FROM public.%I WHERE owner_id = %L', t, v_alice), 0);
    PERFORM pg_temp.expect_rows(format('bob UPDATE %s of alice', t),
      format('UPDATE public.%I SET owner_id = owner_id WHERE owner_id = %L', t, v_alice), 0);
    PERFORM pg_temp.expect_rows(format('bob DELETE %s of alice', t),
      format('DELETE FROM public.%I WHERE owner_id = %L', t, v_alice), 0);
  END LOOP;

  -- Writing rows that claim alice as owner is rejected by WITH CHECK.
  PERFORM pg_temp.expect_error('bob INSERT project as alice',
    format('INSERT INTO projects (owner_id, key, title) VALUES (%L, ''x'', ''x'')', v_alice), ARRAY['42501']);
  PERFORM pg_temp.expect_error('bob INSERT note as alice',
    format('INSERT INTO notes (owner_id, slug, type, title) VALUES (%L, ''x'', ''note'', ''x'')', v_alice), ARRAY['42501']);
  PERFORM pg_temp.expect_error('bob INSERT capture as alice',
    format('INSERT INTO captures (owner_id, client_id, source, kind, raw_text) VALUES (%L, gen_random_uuid(), ''mac'', ''text'', ''x'')', v_alice),
    ARRAY['42501']);
  PERFORM pg_temp.expect_error('bob INSERT settings as alice',
    format('INSERT INTO settings (owner_id) VALUES (%L)', v_alice), ARRAY['42501', '23505']);
  PERFORM pg_temp.expect_error('bob INSERT tandem_environment as alice',
    format('INSERT INTO tandem_environments (owner_id, environment_key) VALUES (%L, ''x'')', v_alice), ARRAY['42501']);
  -- Moving bob's own row to alice is rejected too.
  PERFORM pg_temp.expect_error('bob UPDATE own note owner_id to alice',
    format('UPDATE notes SET owner_id = %L WHERE slug = ''bob-note''', v_alice), ARRAY['42501']);
  -- Fetching by primary key returns nothing.
  PERFORM pg_temp.expect_rows('bob SELECT alice note by id',
    format('SELECT count(*) FROM notes WHERE id = %L', pg_temp.uid('alice_note')), 0);
  PERFORM pg_temp.expect_rows('bob SELECT alice capture by id',
    format('SELECT count(*) FROM captures WHERE id = %L', pg_temp.uid('alice_capture')), 0);
END $$;

-- Trash: bob can neither trash, restore nor delete forever alice's notes.
RESET ROLE;
UPDATE notes SET deleted_at = now() WHERE id = pg_temp.uid('alice_note');
SELECT pg_temp.act_as('bob');
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('bob restore alice trashed note',
    format('UPDATE notes SET deleted_at = NULL WHERE id = %L', pg_temp.uid('alice_note')), 0);
  PERFORM pg_temp.expect_rows('bob delete forever alice trashed note',
    format('SELECT cortex_delete_notes_forever(ARRAY[%L]::uuid[])', pg_temp.uid('alice_note')), 0);
  PERFORM pg_temp.expect_rows('bob trash alice note',
    format('UPDATE notes SET deleted_at = now() WHERE owner_id = %L', pg_temp.uid('alice')), 0);
END $$;
RESET ROLE;
UPDATE notes SET deleted_at = NULL WHERE id = pg_temp.uid('alice_note');
SELECT pg_temp.act_as('bob');

-- ---------------------------------------------------------------- 2. cross-tenant FK attacks
DO $$
DECLARE
  v_alice_note uuid := pg_temp.uid('alice_note');
  v_alice_capture uuid := pg_temp.uid('alice_capture');
  v_bob uuid := pg_temp.uid('bob');
BEGIN
  PERFORM pg_temp.expect_error('link bob note -> alice note',
    format('INSERT INTO links (from_id, to_id, kind) SELECT id, %L, ''relates'' FROM notes WHERE slug = ''bob-note''', v_alice_note),
    ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('link alice note -> bob note',
    format('INSERT INTO links (from_id, to_id, kind) SELECT %L, id, ''relates'' FROM notes WHERE slug = ''bob-note''', v_alice_note),
    ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('attachment on alice note',
    format('INSERT INTO attachments (note_id, storage_path, filename, mime, bytes) VALUES (%L, %L, ''x.pdf'', ''application/pdf'', 1)',
      v_alice_note, v_bob || '/x.pdf'), ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('attachment on alice capture',
    format('INSERT INTO attachments (capture_id, storage_path, filename, mime, bytes) VALUES (%L, %L, ''x.pdf'', ''application/pdf'', 1)',
      v_alice_capture, v_bob || '/x.pdf'), ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('promotion of alice note',
    format('INSERT INTO promotions (note_id, environment_key) VALUES (%L, ''bob-env'')', v_alice_note),
    ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('promotion into alice environment',
    'INSERT INTO promotions (note_id, environment_key) SELECT id, ''alice-env'' FROM notes WHERE slug = ''bob-note''',
    ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('note linked to alice capture',
    format('INSERT INTO notes (slug, type, title, capture_id) VALUES (''steal'', ''note'', ''x'', %L)', v_alice_capture),
    ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('note in alice project',
    'INSERT INTO notes (project_key, slug, type, title) VALUES (''alice-proj'', ''steal2'', ''note'', ''x'')',
    ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('project_environment on alice project/env',
    'INSERT INTO project_environments (project_key, environment_key) VALUES (''alice-proj'', ''alice-env'')',
    ARRAY['23503', '42501']);
  PERFORM pg_temp.expect_error('re-point bob note at alice capture',
    format('UPDATE notes SET capture_id = %L WHERE slug = ''bob-note''', v_alice_capture), ARRAY['23503', '42501']);
END $$;

-- ---------------------------------------------------------------- 2b. storage paths in rows
DO $$
DECLARE
  v_alice uuid := pg_temp.uid('alice');
  v_bob uuid := pg_temp.uid('bob');
BEGIN
  -- A capture/attachment pointing at alice's object would make service-role functions read it for bob.
  PERFORM pg_temp.expect_error('audio_path in alice folder',
    format('INSERT INTO captures (client_id, source, kind, audio_path) VALUES (gen_random_uuid(), ''mac'', ''audio'', %L)',
      v_alice || '/secret.m4a'), ARRAY['23514']);
  PERFORM pg_temp.expect_error('audio_path traversal',
    format('INSERT INTO captures (client_id, source, kind, audio_path) VALUES (gen_random_uuid(), ''mac'', ''audio'', %L)',
      v_bob || '/../' || v_alice || '/secret.m4a'), ARRAY['23514']);
  PERFORM pg_temp.expect_error('storage_path in alice folder',
    format('INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (%L, ''x'', ''text/plain'', 1)',
      v_alice || '/a1-secret.pdf'), ARRAY['23514']);
  PERFORM pg_temp.expect_error('storage_path traversal',
    format('INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (%L, ''x'', ''text/plain'', 1)',
      v_bob || '/./../' || v_alice || '/a1-secret.pdf'), ARRAY['23514']);
  PERFORM pg_temp.expect_error('storage_path backslash',
    format('INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (%L, ''x'', ''text/plain'', 1)',
      v_bob || E'/..\\x.pdf'), ARRAY['23514']);
  PERFORM pg_temp.expect_ok('own audio_path accepted',
    format('INSERT INTO captures (client_id, source, kind, audio_path) VALUES (gen_random_uuid(), ''mac'', ''audio'', %L)',
      v_bob || '/c1.m4a'));
  PERFORM pg_temp.expect_ok('own storage_path with dots in name accepted',
    format('INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (%L, ''a..b.pdf'', ''application/pdf'', 1)',
      v_bob || '/x1-a..b.pdf'));
END $$;

-- ---------------------------------------------------------------- 3. internal tables
DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH t IN ARRAY ARRAY['cortex_internal_config', 'cortex_storage_cleanup'] LOOP
      PERFORM pg_temp.expect_error(format('%s SELECT %s', r, t),
        format('SET LOCAL ROLE %I; SELECT count(*) FROM public.%I', r, t), ARRAY['42501']);
      PERFORM pg_temp.expect_error(format('%s DELETE %s', r, t),
        format('SET LOCAL ROLE %I; DELETE FROM public.%I', r, t), ARRAY['42501']);
    END LOOP;
    PERFORM pg_temp.expect_error(format('%s INSERT cortex_internal_config', r),
      format('SET LOCAL ROLE %I; INSERT INTO public.cortex_internal_config VALUES (''webhook_secret'', ''x'')', r),
      ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('%s UPDATE cortex_internal_config', r),
      format('SET LOCAL ROLE %I; UPDATE public.cortex_internal_config SET value = ''x''', r), ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('%s INSERT cortex_storage_cleanup', r),
      format('SET LOCAL ROLE %I; INSERT INTO public.cortex_storage_cleanup (owner_id, bucket, path) VALUES (gen_random_uuid(), ''audio'', ''x'')', r),
      ARRAY['42501']);
    -- Internal SECURITY DEFINER functions are not callable through PostgREST.
    PERFORM pg_temp.expect_error(format('%s cortex_invoke_function', r),
      format('SET LOCAL ROLE %I; SELECT public.cortex_invoke_function(''embed'', ''{}'')', r), ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('%s cortex_create_user_defaults', r),
      format('SET LOCAL ROLE %I; SELECT public.cortex_create_user_defaults(gen_random_uuid())', r), ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('%s cortex_expire_audio', r),
      format('SET LOCAL ROLE %I; SELECT public.cortex_expire_audio()', r), ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('%s cortex_purge_trash', r),
      format('SET LOCAL ROLE %I; SELECT public.cortex_purge_trash()', r), ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('%s cortex_retry_attachments', r),
      format('SET LOCAL ROLE %I; SELECT public.cortex_retry_attachments()', r), ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('%s cortex_retry_embeddings', r),
      format('SET LOCAL ROLE %I; SELECT public.cortex_retry_embeddings()', r), ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('%s cortex_sync_attachment_chunks', r),
      format('SET LOCAL ROLE %I; SELECT public.cortex_sync_attachment_chunks(gen_random_uuid(), ARRAY[''x''])', r), ARRAY['42501']);
  END LOOP;
  PERFORM pg_temp.expect_error('anon cortex_delete_notes_forever',
    'SET LOCAL ROLE anon; SELECT public.cortex_delete_notes_forever(ARRAY[gen_random_uuid()])', ARRAY['42501']);
END $$;

RESET ROLE;
DO $$
DECLARE
  t text;
BEGIN
  -- anon has no table privileges at all.
  FOREACH t IN ARRAY ARRAY[
    'projects', 'tandem_environments', 'project_environments', 'captures', 'notes',
    'attachments', 'links', 'promotions', 'settings'
  ] LOOP
    PERFORM pg_temp.expect_error(format('anon SELECT %s', t),
      format('SET LOCAL ROLE anon; SELECT count(*) FROM public.%I', t), ARRAY['42501']);
  END LOOP;
  PERFORM pg_temp.expect_error('anon search_notes',
    'SET LOCAL ROLE anon; SELECT count(*) FROM public.search_notes(''x'')', ARRAY['42501']);

  -- Catalog invariants: RLS forced on every user/internal table; definer functions pinned.
  FOREACH t IN ARRAY ARRAY[
    'projects', 'tandem_environments', 'project_environments', 'captures', 'notes',
    'attachments', 'attachment_chunks', 'links', 'promotions', 'settings', 'cortex_internal_config', 'cortex_storage_cleanup'
  ] LOOP
    ASSERT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = format('public.%I', t)::regclass),
      format('%s must have ENABLE + FORCE ROW LEVEL SECURITY', t);
    PERFORM pg_temp.pass();
  END LOOP;
  ASSERT NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('cortex_internal_config', 'cortex_storage_cleanup')
      AND roles && ARRAY['public', 'anon', 'authenticated']::name[]
  ), 'internal tables must have no policies for public/anon/authenticated';
  PERFORM pg_temp.pass();
  ASSERT NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('projects', 'tandem_environments', 'project_environments', 'captures', 'notes',
                        'attachments', 'attachment_chunks', 'links', 'promotions', 'settings')
      AND roles && ARRAY['public', 'anon']::name[]
  ), 'user tables must have no policies for public/anon';
  PERFORM pg_temp.pass();
  ASSERT NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
      AND NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%')
  ), 'every SECURITY DEFINER function must pin search_path';
  PERFORM pg_temp.pass();
  ASSERT NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
      AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  ), 'SECURITY DEFINER functions must not be executable by anon/authenticated';
  PERFORM pg_temp.pass();
END $$;

-- ---------------------------------------------------------------- 4. search_notes owner spoofing
SELECT pg_temp.act_as('bob');
DO $$
BEGIN
  PERFORM pg_temp.expect_error('bob search_notes with p_owner_id = alice',
    format('SELECT count(*) FROM search_notes(''secret'', NULL, ''*'', true, NULL, NULL, 20, %L)', pg_temp.uid('alice')),
    ARRAY['42501']);
  PERFORM pg_temp.expect_rows('bob search_notes own scope never sees alice',
    'SELECT count(*) FROM search_notes(''alice secret solution'', NULL, ''*'', true, NULL, NULL, 100) WHERE slug LIKE ''alice-%''', 0);
  PERFORM pg_temp.expect_rows('bob search_notes passing own id works',
    format('SELECT count(*) FROM search_notes(''bob'', NULL, ''*'', true, NULL, NULL, 20, %L)', pg_temp.uid('bob')), 1);
  PERFORM pg_temp.expect_rows('bob search_notes alice project key sees nothing',
    'SELECT count(*) FROM search_notes('''', NULL, ''alice-proj'', false, NULL, NULL, 100)', 0);
END $$;

-- service_role (no auth.uid()) scopes by p_owner_id, which is how Edge Functions search.
RESET ROLE;
SELECT pg_temp.act_as(NULL, 'service_role');
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('service_role search_notes scoped to alice',
    format('SELECT count(*) FROM search_notes(''secret'', NULL, ''*'', true, NULL, NULL, 20, %L)', pg_temp.uid('alice')), 1);
  PERFORM pg_temp.expect_rows('service_role search_notes without owner returns nothing',
    'SELECT count(*) FROM search_notes(''secret'', NULL, ''*'')', 0);
END $$;
RESET ROLE;

-- ---------------------------------------------------------------- 5. injection strings in p_query
SELECT pg_temp.act_as('bob');
DO $$
DECLARE
  q text;
BEGIN
  FOREACH q IN ARRAY ARRAY[
    '''; DROP TABLE notes; --',
    ''' OR 1=1 --',
    'foo & ! | (bar',
    '!!!:*&|()<->',
    '"unterminated',
    '\\x00 \\'' $q$ $body$ dollar-quotes',
    repeat('a', 20000),
    'secret'' UNION SELECT id, project_key, slug, type, title, summary, status, stale, token_estimate, tags, 1.0, updated_at FROM notes --'
  ] LOOP
    PERFORM pg_temp.expect_rows(format('injection %s returns no alice rows', left(q, 40)),
      format('SELECT count(*) FROM search_notes(%L, NULL, ''*'', true, NULL, NULL, 100) WHERE slug LIKE ''alice-%%''', q), 0);
    PERFORM pg_temp.expect_ok(format('injection %s is just a query', left(q, 40)),
      format('SELECT count(*) FROM search_notes(%L, NULL, %L)', q, q));
  END LOOP;
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT to_regclass('public.notes') IS NOT NULL, 'notes table must survive injection attempts';
  ASSERT (SELECT count(*) FROM notes WHERE owner_id = pg_temp.uid('alice')) = 2, 'alice notes must be intact';
  PERFORM pg_temp.pass();
END $$;

-- ---------------------------------------------------------------- 6. storage.objects path traversal
DO $$
DECLARE
  v_alice uuid := pg_temp.uid('alice');
  v_bob uuid := pg_temp.uid('bob');
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'verify_security: storage schema missing, storage checks skipped';
    RETURN;
  END IF;
  INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('audio', v_alice || '/secret.m4a', v_alice::text);

  PERFORM pg_temp.act_as('bob');
  PERFORM pg_temp.expect_error('storage traversal <bob>/../<alice>/x.m4a',
    format('INSERT INTO storage.objects (bucket_id, name) VALUES (''audio'', %L)', v_bob || '/../' || v_alice || '/x.m4a'),
    ARRAY['42501']);
  PERFORM pg_temp.expect_error('storage dot segment <bob>/./x.m4a',
    format('INSERT INTO storage.objects (bucket_id, name) VALUES (''audio'', %L)', v_bob || '/./x.m4a'),
    ARRAY['42501']);
  PERFORM pg_temp.expect_error('storage write into alice folder',
    format('INSERT INTO storage.objects (bucket_id, name) VALUES (''files'', %L)', v_alice || '/x.pdf'),
    ARRAY['42501']);
  PERFORM pg_temp.expect_error('storage write outside cortex buckets',
    format('INSERT INTO storage.objects (bucket_id, name) VALUES (''other'', %L)', v_bob || '/x.pdf'),
    ARRAY['42501', '23503']);
  PERFORM pg_temp.expect_rows('storage read alice object',
    format('SELECT count(*) FROM storage.objects WHERE name = %L', v_alice || '/secret.m4a'), 0);
  PERFORM pg_temp.expect_rows('storage traversal read of alice object',
    format('SELECT count(*) FROM storage.objects WHERE name LIKE %L', v_bob || '/../%'), 0);
  -- The Storage API sets this before deleting; with it, only RLS stands between bob and the row.
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  PERFORM pg_temp.expect_rows('storage delete alice object',
    format('DELETE FROM storage.objects WHERE name = %L', v_alice || '/secret.m4a'), 0);
  PERFORM pg_temp.expect_rows('storage rename alice object into bob folder',
    format('UPDATE storage.objects SET name = %L WHERE name = %L', v_bob || '/stolen.m4a', v_alice || '/secret.m4a'), 0);
  PERFORM pg_temp.expect_ok('storage write own folder',
    format('INSERT INTO storage.objects (bucket_id, name) VALUES (''audio'', %L)', v_bob || '/ok.m4a'));
  PERFORM pg_temp.expect_error('storage rename own object via traversal',
    format('UPDATE storage.objects SET name = %L WHERE name = %L', v_bob || '/../' || v_alice || '/x.m4a', v_bob || '/ok.m4a'),
    ARRAY['42501']);
  RESET ROLE;
END $$;
RESET ROLE;

-- ---------------------------------------------------------------- 7. constraints
SELECT pg_temp.act_as('bob');
DO $$
BEGIN
  -- body_md is limited to 6000 UTF-8 bytes, not characters.
  PERFORM pg_temp.expect_ok('6000-byte Cyrillic body', 'INSERT INTO notes (slug, type, title, body_md) VALUES (''ru-max'', ''note'', ''x'', repeat(''я'', 3000))');
  PERFORM pg_temp.expect_error('6001-byte Cyrillic body',
    'INSERT INTO notes (slug, type, title, body_md) VALUES (''ru-over'', ''note'', ''x'', repeat(''я'', 3000) || ''a'')', ARRAY['23514']);
  PERFORM pg_temp.expect_ok('6000-byte emoji body', 'INSERT INTO notes (slug, type, title, body_md) VALUES (''emoji-max'', ''note'', ''x'', repeat(''😀'', 1500))');
  PERFORM pg_temp.expect_error('6003-byte emoji body (1 emoji past limit)',
    'INSERT INTO notes (slug, type, title, body_md) VALUES (''emoji-over'', ''note'', ''x'', repeat(''😀'', 1499) || ''ab'' || ''😀'')', ARRAY['23514']);
  PERFORM pg_temp.expect_error('update past the byte limit',
    'UPDATE notes SET body_md = body_md || ''я'' WHERE slug = ''ru-max''', ARRAY['23514']);
  -- Attachments: 1..25 MB.
  PERFORM pg_temp.expect_error('attachment 25 MB + 1',
    format('INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (%L, ''x'', ''x/y'', 26214401)', pg_temp.uid('bob') || '/big'),
    ARRAY['23514']);
  PERFORM pg_temp.expect_error('attachment 0 bytes',
    format('INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (%L, ''x'', ''x/y'', 0)', pg_temp.uid('bob') || '/zero'),
    ARRAY['23514']);
  PERFORM pg_temp.expect_error('attachment negative bytes',
    format('INSERT INTO attachments (storage_path, filename, mime, bytes) VALUES (%L, ''x'', ''x/y'', -1)', pg_temp.uid('bob') || '/neg'),
    ARRAY['23514']);
  -- Self-link.
  PERFORM pg_temp.expect_error('self link',
    'INSERT INTO links (from_id, to_id, kind) SELECT id, id, ''relates'' FROM notes WHERE slug = ''bob-note''', ARRAY['23514']);
  -- Enumerations.
  PERFORM pg_temp.expect_error('invalid note status',
    'UPDATE notes SET status = ''finished'' WHERE slug = ''bob-note''', ARRAY['23514']);
  PERFORM pg_temp.expect_error('invalid note reuse_status',
    'UPDATE notes SET reuse_status = ''maybe'' WHERE slug = ''bob-note''', ARRAY['23514']);
  PERFORM pg_temp.expect_error('invalid capture source',
    'INSERT INTO captures (client_id, source, kind, raw_text) VALUES (gen_random_uuid(), ''evil'', ''text'', ''x'')', ARRAY['23514']);
  PERFORM pg_temp.expect_error('raw_text over 100000 bytes',
    'INSERT INTO captures (client_id, source, kind, raw_text) VALUES (gen_random_uuid(), ''mac'', ''text'', repeat(''a'', 100001))', ARRAY['23514']);
END $$;
RESET ROLE;

-- ---------------------------------------------------------------- 8. secrets (0011)
SELECT pg_temp.act_as('bob');
DO $$
DECLARE
  t text;
  v_alice uuid := pg_temp.uid('alice');
  v_secret uuid := 'd1000000-0000-4000-8000-0000000000d1';
  v_insert text := 'INSERT INTO secrets (id, owner_id, name, kind, ciphertext, nonce, crypto_version, agent_access)
    VALUES (gen_random_uuid(), %L, ''bob-key'', ''value'', ''x'', repeat(''n'', 16), 1, %L)';
BEGIN
  FOREACH t IN ARRAY ARRAY['secret_vaults', 'secrets', 'secret_access_log'] LOOP
    PERFORM pg_temp.expect_rows(format('bob SELECT %s of alice', t), format('SELECT count(*) FROM public.%I', t), 0);
  END LOOP;
  PERFORM pg_temp.expect_rows('bob SELECT alice secret by id',
    format('SELECT count(*) FROM secrets WHERE id = %L', v_secret), 0);
  PERFORM pg_temp.expect_rows('bob UPDATE alice secret', 'UPDATE secrets SET agent_access = true', 0);
  PERFORM pg_temp.expect_rows('bob DELETE alice secret', format('DELETE FROM secrets WHERE id = %L', v_secret), 0);

  -- The vault row and the log are append-only, for their owner too.
  FOREACH t IN ARRAY ARRAY['secret_vaults', 'secret_access_log'] LOOP
    PERFORM pg_temp.expect_error(format('UPDATE %s', t), format('UPDATE public.%I SET created_at = now()', t), ARRAY['42501']);
    PERFORM pg_temp.expect_error(format('DELETE %s', t), format('DELETE FROM public.%I', t), ARRAY['42501']);
  END LOOP;

  PERFORM pg_temp.expect_error('bob INSERT vault as alice',
    format('INSERT INTO secret_vaults (owner_id, key_check, nonce, crypto_version) VALUES (%L, ''x'', repeat(''n'', 16), 1)', v_alice),
    ARRAY['42501', '23505']);
  PERFORM pg_temp.expect_ok('bob INSERT own vault',
    'INSERT INTO secret_vaults (key_check, nonce, crypto_version) VALUES (''x'', repeat(''n'', 16), 1)');
  PERFORM pg_temp.expect_error('bob INSERT secret as alice', format(v_insert, v_alice, false), ARRAY['42501']);
  PERFORM pg_temp.expect_error('INSERT secret with agent_access on', format(v_insert, pg_temp.uid('bob'), true), ARRAY['42501']);
  PERFORM pg_temp.expect_ok('bob INSERT own secret', format(v_insert, pg_temp.uid('bob'), false));
  PERFORM pg_temp.expect_error('bob moves own secret to alice',
    format('UPDATE secrets SET owner_id = %L', v_alice), ARRAY['42501']);
  PERFORM pg_temp.expect_error('log row for another owner',
    format('INSERT INTO secret_access_log (owner_id, secret_id, secret_name, action, client) VALUES (%L, %L, ''x'', ''run'', ''x'')',
      v_alice, v_secret), ARRAY['42501']);
  PERFORM pg_temp.expect_error('backdated log row',
    format('INSERT INTO secret_access_log (secret_id, secret_name, action, client, created_at) VALUES (%L, ''x'', ''run'', ''x'', now())',
      v_secret), ARRAY['42501']);
END $$;
RESET ROLE;
DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['secret_vaults', 'secrets', 'secret_access_log'] LOOP
    -- service_role too: Edge Functions have no business here.
    FOREACH r IN ARRAY ARRAY['anon', 'service_role'] LOOP
      PERFORM pg_temp.expect_error(format('%s SELECT %s', r, t),
        format('SET LOCAL ROLE %I; SELECT count(*) FROM public.%I', r, t), ARRAY['42501']);
      ASSERT NOT has_table_privilege(r, format('public.%I', t), 'INSERT, UPDATE, DELETE, TRUNCATE'),
        format('%s must not write %s', r, t);
    END LOOP;
    ASSERT NOT has_table_privilege('authenticated', format('public.%I', t), 'TRUNCATE'), format('TRUNCATE on %s', t);
    ASSERT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = format('public.%I', t)::regclass),
      format('%s must have ENABLE + FORCE ROW LEVEL SECURITY', t);
    ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t
                         AND roles <> ARRAY['authenticated']::name[]), format('%s policies must be for authenticated only', t);
    PERFORM pg_temp.pass();
  END LOOP;
  ASSERT (SELECT NOT agent_access FROM secrets WHERE name = 'alice-key'), 'alice secret must be untouched';
  PERFORM pg_temp.pass();
END $$;

-- ---------------------------------------------------------------- 9. attachment chunks (0012)
INSERT INTO attachment_chunks (owner_id, attachment_id, chunk_index, content, embedding)
SELECT owner_id, id, 0, 'alice xylophone chunk', (SELECT array_agg(1)::real[]::vector(768) FROM generate_series(1, 768))
FROM attachments WHERE id = pg_temp.uid('alice_attachment');
SELECT pg_temp.act_as('alice');
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('alice reads own chunk', 'SELECT count(*) FROM attachment_chunks', 1);
  PERFORM pg_temp.expect_rows('alice finds the note by its chunk',
    'SELECT count(*) FROM search_notes(''xylophone'', NULL, ''*'') WHERE slug = ''alice-secret''', 1);
  -- Chunks are derived data: read-only for their owner too.
  PERFORM pg_temp.expect_error('alice UPDATE own chunk', 'UPDATE attachment_chunks SET content = ''x''', ARRAY['42501']);
  PERFORM pg_temp.expect_error('alice DELETE own chunk', 'DELETE FROM attachment_chunks', ARRAY['42501']);
  PERFORM pg_temp.expect_error('alice INSERT chunk',
    format('INSERT INTO attachment_chunks (attachment_id, chunk_index, content) VALUES (%L, 1, ''x'')', pg_temp.uid('alice_attachment')),
    ARRAY['42501']);
END $$;
RESET ROLE;
SELECT pg_temp.act_as('bob');
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('bob SELECT chunks of alice', 'SELECT count(*) FROM attachment_chunks', 0);
  PERFORM pg_temp.expect_rows('bob full-text search never reaches alice chunks',
    'SELECT count(*) FROM search_notes(''xylophone'', NULL, ''*'', true, NULL, NULL, 100)', 0);
  PERFORM pg_temp.expect_rows('bob vector search never reaches alice chunks',
    'SELECT count(*) FROM search_notes('''', (SELECT array_agg(1)::real[]::vector(768) FROM generate_series(1, 768)), ''*'', true, NULL, NULL, 100)', 0);
END $$;
RESET ROLE;
DO $$
BEGIN
  PERFORM pg_temp.expect_error('anon SELECT attachment_chunks',
    'SET LOCAL ROLE anon; SELECT count(*) FROM public.attachment_chunks', ARRAY['42501']);
  -- The composite foreign key pins a chunk to the owner of its attachment.
  PERFORM pg_temp.expect_error('chunk of alice attachment owned by bob',
    format('INSERT INTO attachment_chunks (owner_id, attachment_id, chunk_index, content) VALUES (%L, %L, 1, ''x'')',
      pg_temp.uid('bob'), pg_temp.uid('alice_attachment')), ARRAY['23503']);
END $$;

-- ---------------------------------------------------------------- 10. provider API keys (0013)
INSERT INTO auth.users (id, aud, role, email)
SELECT id, 'authenticated', 'authenticated', name || '@example.com' FROM t_ids WHERE name IN ('alice', 'bob');
INSERT INTO provider_api_keys (owner_id, provider, ciphertext, nonce, hint)
VALUES (pg_temp.uid('alice'), 'openai', 'sealed', repeat('n', 16), 'ab12');
DO $$
DECLARE
  r text;
  v_statement text;
BEGIN
  -- Write-only through the Edge Function: a user JWT reaches nothing, not even its own row or the hint.
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_statement IN ARRAY ARRAY[
      'SELECT count(*) FROM provider_api_keys',
      'SELECT ciphertext FROM provider_api_keys',
      'SELECT hint FROM provider_api_keys',
      'INSERT INTO provider_api_keys (owner_id, provider, ciphertext, nonce, hint)
         VALUES (auth.uid(), ''gemini'', ''x'', repeat(''n'', 16), ''ab12'')',
      'UPDATE provider_api_keys SET ciphertext = ''x''',
      'DELETE FROM provider_api_keys'
    ] LOOP
      PERFORM pg_temp.act_as('alice', r);
      PERFORM pg_temp.expect_error(format('%s: %s', r, v_statement), v_statement, ARRAY['42501']);
      RESET ROLE;
    END LOOP;
    ASSERT NOT has_table_privilege(r, 'public.provider_api_keys', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       AND NOT has_any_column_privilege(r, 'public.provider_api_keys', 'SELECT, INSERT, UPDATE, REFERENCES'),
      format('%s must have no privileges on provider_api_keys', r);
    PERFORM pg_temp.pass();
  END LOOP;
  ASSERT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.provider_api_keys'::regclass),
    'provider_api_keys must have ENABLE + FORCE ROW LEVEL SECURITY';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'provider_api_keys'),
    'provider_api_keys must have no policies';
  ASSERT NOT has_table_privilege('service_role', 'public.provider_api_keys', 'TRUNCATE'), 'service_role must not truncate keys';
  PERFORM pg_temp.pass();
END $$;
SELECT pg_temp.act_as(NULL, 'service_role');
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('service_role reads the key of an owner',
    format('SELECT count(*) FROM provider_api_keys WHERE owner_id = %L', pg_temp.uid('alice')), 1);
  PERFORM pg_temp.expect_ok('service_role upserts a key',
    format('INSERT INTO provider_api_keys (owner_id, provider, ciphertext, nonce, hint) VALUES (%L, ''openai'', ''new'', repeat(''n'', 16), ''cd34'')
      ON CONFLICT (owner_id, provider) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, hint = EXCLUDED.hint', pg_temp.uid('alice')));
  PERFORM pg_temp.expect_rows('service_role deletes a key',
    format('DELETE FROM provider_api_keys WHERE owner_id = %L AND provider = ''openai''', pg_temp.uid('alice')), 1);
END $$;
RESET ROLE;

SELECT format('verify_security: all %s checks passed', current_setting('verify.checks')) AS result;

ROLLBACK;

-- Nothing must survive the rollback.
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.notes WHERE owner_id IN
           ('a1000000-0000-4000-8000-0000000000a1', 'b1000000-0000-4000-8000-0000000000b1')) = 0,
    'verify_security left notes behind';
  ASSERT (SELECT count(*) FROM auth.users WHERE id IN
           ('a1000000-0000-4000-8000-0000000000a1', 'b1000000-0000-4000-8000-0000000000b1')) = 0,
    'verify_security left users behind';
END $$;
