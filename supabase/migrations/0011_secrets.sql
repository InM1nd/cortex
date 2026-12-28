-- Secrets: passwords, API keys and .env files, encrypted on the client. Idempotent: safe to re-run.
--   * The server never sees a value or the vault key: `ciphertext` is AES-256-GCM from @cortex/core, padded
--     so that its size only tells the value's length to the next 256 bytes.
--   * Not notes on purpose: no FTS, no embedding, no webhook trigger, not in the realtime publication and no
--     grants for service_role, so search, triage, the mirror and Edge Functions cannot reach these tables.
--   * secret_vaults: one row per user, insert-only for clients. `key_check` is a constant sealed with the vault
--     key: a second device cannot set up a different key, and a wrong recovery code is detected.
--   * secrets.agent_access: a secret can only be created with it off.
--   * secret_access_log: append-only for clients; they cannot choose `owner_id` or `created_at`.

SET search_path = public, extensions;

CREATE TABLE IF NOT EXISTS public.secret_vaults (
  owner_id       uuid PRIMARY KEY DEFAULT auth.uid(),
  key_check      text NOT NULL CHECK (octet_length(key_check) <= 1000),
  nonce          text NOT NULL CHECK (octet_length(nonce) = 16),
  crypto_version int NOT NULL CHECK (crypto_version > 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.secrets (
  -- Chosen by the client: owner_id and id are authenticated together with the ciphertext.
  id             uuid PRIMARY KEY,
  owner_id       uuid NOT NULL DEFAULT auth.uid(),
  name           text NOT NULL CHECK (name ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(name) <= 80),
  project_key    text,
  kind           text NOT NULL CHECK (kind IN ('value', 'env', 'file')),
  description    text NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
  filename       text CHECK (char_length(filename) <= 200),
  env_names      text[] NOT NULL DEFAULT '{}',
  ciphertext     text NOT NULL CHECK (octet_length(ciphertext) <= 200000),
  nonce          text NOT NULL CHECK (octet_length(nonce) = 16),
  crypto_version int NOT NULL CHECK (crypto_version > 0),
  agent_access   boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT secrets_owner_name_key UNIQUE (owner_id, name),
  CONSTRAINT secrets_env_names_kind CHECK (kind = 'env' OR env_names = '{}'),
  -- No cascade: removing the vault row must not silently take the ciphertext with it.
  CONSTRAINT secrets_vault_fk FOREIGN KEY (owner_id) REFERENCES public.secret_vaults (owner_id),
  CONSTRAINT secrets_project_fk FOREIGN KEY (owner_id, project_key) REFERENCES public.projects (owner_id, key)
    ON UPDATE CASCADE ON DELETE SET NULL (project_key)
);

-- No foreign key to secrets: the history of a deleted secret stays.
CREATE TABLE IF NOT EXISTS public.secret_access_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id    uuid NOT NULL DEFAULT auth.uid(),
  secret_id   uuid NOT NULL,
  secret_name text NOT NULL CHECK (char_length(secret_name) <= 80),
  action      text NOT NULL CHECK (action IN ('create', 'update', 'delete', 'run', 'write', 'show', 'allow', 'deny')),
  client      text NOT NULL CHECK (char_length(client) <= 100),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS secret_access_log_owner_idx ON public.secret_access_log (owner_id, created_at DESC);

DROP TRIGGER IF EXISTS set_updated_at ON public.secrets;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.secrets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security and grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['secret_vaults', 'secrets', 'secret_access_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    -- Supabase default privileges grant everything on a new table.
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_owner_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (owner_id = (SELECT auth.uid()))',
      t || '_owner_select', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_owner_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (owner_id = (SELECT auth.uid())%s)',
      t || '_owner_insert', t, CASE t WHEN 'secrets' THEN ' AND NOT agent_access' ELSE '' END);
  END LOOP;
END $$;
REVOKE ALL ON SEQUENCE public.secret_access_log_id_seq FROM PUBLIC, anon, authenticated, service_role;

GRANT INSERT ON public.secret_vaults TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.secrets TO authenticated;
GRANT INSERT (secret_id, secret_name, action, client) ON public.secret_access_log TO authenticated;

DROP POLICY IF EXISTS secrets_owner_update ON public.secrets;
CREATE POLICY secrets_owner_update ON public.secrets FOR UPDATE TO authenticated
  USING (owner_id = (SELECT auth.uid())) WITH CHECK (owner_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS secrets_owner_delete ON public.secrets;
CREATE POLICY secrets_owner_delete ON public.secrets FOR DELETE TO authenticated
  USING (owner_id = (SELECT auth.uid()));
