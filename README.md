# Cortex

Personal Second Brain & reusable solutions library across Android, Mac, CLI/MCP (`brain`), and Tandem.

## Layout

- `apps/android` — `@cortex/android`: Expo app (capture with dictation, Review triage, Notes, Console / Desk styles, widget, Quick Settings tile, share target). See its README.
- `apps/mac` — `@cortex/mac`: Tauri v2 menu bar app (⌥⇧Space capture spotlight, offline SQLite outbox, Inbox, Harvest review, CodeMirror notes, graph). See its README.
- `packages/brain` — `@cortex/brain`: `brain` CLI, MCP server (`brain_search`/`brain_get`/`brain_save`), read-only `~/brain` mirror, `brain check` freshness. See its README.
- `harvest/HARVEST.md` — playbook for harvesting repos into Cortex with an agent.
- `packages/core` — `@cortex/core`: Zod schemas, budget/token helpers, repo identity, outbox, typed `Database`. Runs in Node, browsers, React Native and Deno.
- `supabase/migrations/0001_init.sql` — schema, RLS, hybrid `search_notes`, webhooks, cron jobs, storage buckets.
- `supabase/migrations/0002_user_defaults.sql` — `settings` row + `_shared` project per user (`on_auth_user_created` trigger, `ensure_user_defaults()` RPC).
- `supabase/functions` — Edge Functions (`process-capture`, `process-file`, `embed`, `search`, `transcribe` for dictation, and `main` router for self-hosted edge-runtime).
- `supabase/migrations/0003_security_hardening.sql` — FORCE RLS on internal tables, `search_notes` owner-spoofing guard, owned-path checks on `audio_path`/`storage_path` and Storage policies, pinned `search_path` on SECURITY DEFINER functions.
- `supabase/migrations/0004_multi_speaker.sql` — `settings.multi_speaker` (default off): speaker labels in transcripts and meeting overviews.
- `supabase/migrations/0005_gemini_35.sql` — `transcribe_model` default `gemini-3.5-flash`; rows still on the retired `gemini-2.5-flash` move to it.
- `supabase/migrations/0006_shared_origin_links.sql` — `derived_from` links from each live `_shared` note to its origin repo's project card (`source->>'repo_key'`); idempotent.
- `supabase/migrations/0009_search_vector_threshold.sql` — `search_notes` vector branch keeps only notes within cosine distance 0.65, so generic queries stop filling the limit with unrelated notes.
- `supabase/tests/verify_schema.sql` — schema contract checks (rolled back after running).
- `supabase/tests/verify_security.sql` — adversarial RLS, FK, storage-traversal, injection and constraint checks (rolled back after running).
- `scripts/security-scan.mjs` — public-repo hygiene gate (keys, tokens, JWTs, tailnet hosts, home paths, personal emails, secret files).
- `.github/workflows/` — `ci.yml` (scan, Node, Deno, Expo prebuild, macOS cargo) and `release.yml` (signed Mac updater bundle + Android APK on `v*` tags). See [`docs/RELEASING.md`](docs/RELEASING.md).

## Checks

```sh
pnpm security:scan
pnpm install && pnpm typecheck && pnpm test && pnpm build
cd supabase/functions && deno task check && deno lint && deno task test
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/verify_schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/verify_security.sql
```

A fake secret in a test fixture needs the marker `security-scan: allow` on the same line.

## Database setup

After applying the migrations (all of `supabase/migrations/`, in filename order), point triggers and pg_cron at the functions (values in `.env.example`):

```sql
INSERT INTO public.cortex_internal_config (key, value) VALUES
  ('functions_base_url', 'http://functions:9000'),
  ('webhook_secret', '<CORTEX_WEBHOOK_SECRET>')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
```

Without `functions_base_url` the webhooks and the retry job are skipped. Expired audio paths are queued in `cortex_storage_cleanup` for deletion through the Storage API.
