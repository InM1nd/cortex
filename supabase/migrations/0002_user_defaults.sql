-- Per-user defaults: a `settings` row and the `_shared` project. Idempotent: safe to re-run.

SET search_path = public, extensions;

-- Runs as the function owner (BYPASSRLS on Supabase): the new user has no JWT yet.
CREATE OR REPLACE FUNCTION public.cortex_create_user_defaults(p_owner uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.settings (owner_id) VALUES (p_owner) ON CONFLICT DO NOTHING;
  INSERT INTO public.projects (owner_id, key, title, summary)
  VALUES (p_owner, '_shared', 'Shared', 'Cross-project reusable knowledge')
  ON CONFLICT DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.cortex_create_user_defaults(NEW.id);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Callable by the signed-in user (e.g. on login); RLS scopes both inserts to auth.uid().
CREATE OR REPLACE FUNCTION public.ensure_user_defaults()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner uuid := auth.uid();
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'ensure_user_defaults requires an authenticated user' USING ERRCODE = '28000';
  END IF;
  INSERT INTO public.settings (owner_id) VALUES (v_owner) ON CONFLICT DO NOTHING;
  INSERT INTO public.projects (owner_id, key, title, summary)
  VALUES (v_owner, '_shared', 'Shared', 'Cross-project reusable knowledge')
  ON CONFLICT DO NOTHING;
END $$;

REVOKE ALL ON FUNCTION public.cortex_create_user_defaults(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cortex_create_user_defaults(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.ensure_user_defaults() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_user_defaults() TO authenticated, service_role;

-- Backfill users created before this migration.
SELECT public.cortex_create_user_defaults(id) FROM auth.users;
