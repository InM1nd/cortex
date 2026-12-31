-- Users' own provider API keys (Gemini, Anthropic, OpenAI). Idempotent: safe to re-run.
--   * Write-only for clients: no grants and no policies for anon/authenticated. The `provider-keys` Edge
--     Function is the only way in, and it answers with a status and `hint`, never with a key.
--   * `ciphertext` is AES-256-GCM from supabase/functions/_shared/providerKeys.ts. The encryption key comes from
--     the functions' environment, so a database dump alone does not reveal a provider key.
--   * Unlike `secrets` (0011) the server can decrypt these: it has to call the providers with them.

SET search_path = public, extensions;

CREATE TABLE IF NOT EXISTS public.provider_api_keys (
  owner_id   uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  provider   text NOT NULL CHECK (provider IN ('gemini', 'anthropic', 'openai')),
  ciphertext text NOT NULL CHECK (octet_length(ciphertext) <= 1000),
  nonce      text NOT NULL CHECK (octet_length(nonce) = 16),
  -- Last characters of the key, shown in Settings.
  hint       text NOT NULL CHECK (char_length(hint) = 4),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, provider)
);

DROP TRIGGER IF EXISTS set_updated_at ON public.provider_api_keys;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.provider_api_keys
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.provider_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_api_keys FORCE ROW LEVEL SECURITY;
-- Supabase default privileges grant everything on a new table.
REVOKE ALL ON public.provider_api_keys FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.provider_api_keys TO service_role;
