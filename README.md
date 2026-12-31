<p align="center"><img src="apps/mac/src-tauri/icons/128x128@2x.png" width="96" alt="Cortex app icon"></p>

<h1 align="center">Cortex</h1>

<p align="center">Shared memory for you and your AI coding agents.<br>
Mac app · Android app · command line and MCP server · self-hosted</p>

<p align="center">
<a href="https://github.com/InM1nd/cortex/actions/workflows/ci.yml"><img src="https://github.com/InM1nd/cortex/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
<a href="https://github.com/InM1nd/cortex/releases/latest"><img src="https://img.shields.io/github/v/release/InM1nd/cortex" alt="Latest release"></a>
</p>

![The map: notes grouped by project, with their links](docs/screenshots/map.webp)

A coding agent that starts in one repository does not know what was decided in another. Cortex keeps your notes and
your agents' findings in one library. You capture a thought on the Mac or the phone, AI suggests where it belongs, and
you approve it. Agents search the same library over MCP while they work.

Read the [case study](https://inm1nd.vercel.app/projects/cortex/) for the reasoning behind it.

## What it does

- **Capture anywhere.** Text, dictation or files, from a shortcut on the Mac or a widget on Android. Captures wait on
  the device when you are offline.
- **AI proposes, you decide.** Each capture gets a suggested type, project, tags and links. It becomes a note only when
  you accept it.
- **Agents remember.** The `brain` MCP server lets Claude Code, Codex or OpenCode search, read, link and save notes. What
  they save starts as a draft by default.
- **Search by words and by meaning.** Full-text, fuzzy and vector search in Postgres, scoped to the current repository
  plus a shared library.
- **A map that stays still.** Four fixed layouts show how notes and projects connect.
- **Secrets, kept apart.** Passwords and `.env` files are encrypted on the device and never sent to an AI model or
  indexed for search. Agent access is off until you allow it for a secret.

| Review a suggestion | Secrets |
| --- | --- |
| ![Review: an AI suggestion waiting for a decision](docs/screenshots/review.webp) | ![Secrets: hidden values, agent access and the access log](docs/screenshots/secrets.webp) |

![Android: review, notes and projects](docs/screenshots/android.webp)

<sub>All screenshots show demo data. The Android screens are from the browser preview.</sub>

## How it works

```mermaid
flowchart LR
  A[Mac app] --> Q[Local queue]
  B[Android app] --> Q
  Q --> S[(Supabase<br>Postgres)]
  S <--> T[Edge Functions<br>AI sorting, embeddings]
  S --> R[Your review]
  R --> S
  S <--> M[brain<br>CLI and MCP]
  M <--> G[Coding agents]
```

TypeScript throughout: React and Tauri (Rust shell) on the Mac, Expo on Android, Deno for the Edge Functions. Rules shared
by all of them live in one package, `packages/core`.

## Status and limits

- A personal project in active use since December 2026. There is no hosted version: you need your own Supabase server.
- The Mac build is for Apple Silicon and is not notarized by Apple. Android is a signed APK outside Google Play.
- Captures and notes are sent to the AI provider you configure (Gemini, Claude or an OpenAI-compatible one) for sorting,
  and to Gemini for embeddings.
- When a model is overloaded, the same recording, file or capture goes to the next one in the
  [fallback order](#when-a-model-is-overloaded), including any paid provider whose API key you set.
- Secrets have had no independent security audit, and they do not protect against a malicious program running as you. See
  [what they protect against](packages/brain/README.md#what-this-protects-against). They are not in the Android app yet.

## Try it without a server

The Mac interface runs in a browser with demo data (Node ≥ 22.18 and pnpm):

```sh
pnpm install
VITE_MOCK=1 pnpm --filter @cortex/mac dev   # http://localhost:1420
```

## Run your own

1. Set up a Supabase project, self-hosted or cloud, and [prepare the database](#database-setup).
2. Deploy `supabase/functions` with the values described in [`.env.example`](.env.example).
3. Install the apps from the [latest release](https://github.com/InM1nd/cortex/releases/latest) and enter your server's URL and anon key.
4. Install [`brain`](packages/brain/README.md) and [connect your agents](harvest/HARVEST.md#0-setup-once-per-machine).

### When a model is overloaded

On HTTP 408, 429, 500, 502, 503, 504 or 529 the functions try the next model. Any other error stops the chain. Providers
without an API key are skipped, so leave `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` empty to stay on Gemini only.
[A key saved in Settings](#your-own-api-keys) counts too.

| Task | Order |
| --- | --- |
| Dictation, voice notes | `transcribe_model` from settings, `gemini-3.5-flash-lite`, `gemini-3.8-flash`, OpenAI `gpt-transcribe` |
| PDFs and images | `transcribe_model` from settings, `gemini-3.5-flash-lite`, `gemini-3.8-flash`, `claude-opus-5-5`, OpenAI `gpt-6.1-terra` |
| Sorting | `triage_model` from settings, `gemini-3.5-flash-lite`, `gemini-3.8-flash`, then `claude-opus-5-5` and `gpt-6.1-terra`, except the provider already chosen in settings |

Claude does not take audio. OpenAI transcripts have no speaker labels. HEIC images are read by Gemini only. With
`OPENAI_BASE_URL` set, the OpenAI steps go to that endpoint and work only if it serves these models. The function log names
the model that answered.

### Your own API keys

Settings → API keys in the Mac and Android apps takes a Gemini, Anthropic or OpenAI key. It is used instead of the
server's environment variable; **Clear** goes back to that variable.

- Apps can save and clear a key but never read it back: they see where the key comes from and its last four characters.
- Keys are stored with AES-256-GCM in `provider_api_keys`, which only the Edge Functions can access. The server decrypts
  them to call the provider, so whoever runs the server can too.
- Set `PROVIDER_KEYS_ENCRYPTION_KEY` to encrypt with a separate secret instead of one derived from the service-role key.
- A saved OpenAI key always goes to OpenAI, even with `OPENAI_BASE_URL` set. Dictation, voice notes, files and embeddings
  still need a Gemini key, yours or the server's.

## Repository layout

- `apps/android` — `@cortex/android`: Expo app (capture with dictation, Review triage, Notes, Console / Desk styles, widget, Quick Settings tile, share target). See its README.
- `apps/mac` — `@cortex/mac`: Tauri v2 menu bar app (⌥⇧Space capture spotlight, offline SQLite outbox, Inbox, Harvest review, CodeMirror notes, graph). See its README.
- `packages/brain` — `@cortex/brain`: `brain` CLI, MCP server (11 `brain_*` tools: search, get, save, projects, statuses, links, graph, secrets), client-side encrypted `brain secret` store, session in the macOS Keychain or a 0600 file, read-only `~/brain` mirror, `brain check` freshness. See its README.
- `harvest/HARVEST.md` — playbook for harvesting repos into Cortex with an agent.
- `packages/core` — `@cortex/core`: Zod schemas, budget/token helpers, repo identity, outbox, secret encryption (WebCrypto), typed `Database`. Runs in Node, browsers, React Native and Deno.
- `supabase/functions` — Edge Functions (`process-capture`, `process-file`, `embed`, `search`, `transcribe` for dictation, `provider-keys` for users' own API keys, and `main` router for self-hosted edge-runtime).
- `supabase/tests/verify_schema.sql` — schema contract checks (rolled back after running).
- `supabase/tests/verify_security.sql` — adversarial RLS, FK, storage-traversal, injection and constraint checks (rolled back after running).
- `scripts/security-scan.mjs` — public-repo hygiene gate (keys, tokens, JWTs, tailnet hosts, home paths, personal emails, secret files).
- `.github/workflows/` — `ci.yml` (scan, Node, Deno, Expo prebuild, macOS cargo) and `release.yml` (signed Mac updater bundle + Android APK on `v*` tags). See [`docs/RELEASING.md`](docs/RELEASING.md).

<details>
<summary>Database migrations</summary>

- `supabase/migrations/0001_init.sql` — schema, RLS, hybrid `search_notes`, webhooks, cron jobs, storage buckets.
- `supabase/migrations/0002_user_defaults.sql` — `settings` row + `_shared` project per user (`on_auth_user_created` trigger, `ensure_user_defaults()` RPC).
- `supabase/migrations/0003_security_hardening.sql` — FORCE RLS on internal tables, `search_notes` owner-spoofing guard, owned-path checks on `audio_path`/`storage_path` and Storage policies, pinned `search_path` on SECURITY DEFINER functions.
- `supabase/migrations/0004_multi_speaker.sql` — `settings.multi_speaker` (default off): speaker labels in transcripts and meeting overviews.
- `supabase/migrations/0005_gemini_35.sql` — `transcribe_model` default `gemini-3.5-flash`; rows still on the retired `gemini-2.5-flash` move to it.
- `supabase/migrations/0006_shared_origin_links.sql` — `derived_from` links from each live `_shared` note to its origin repo's project card (`source->>'repo_key'`); idempotent.
- `supabase/migrations/0009_search_vector_threshold.sql` — `search_notes` vector branch keeps only notes within cosine distance 0.65, so generic queries stop filling the limit with unrelated notes.
- `supabase/migrations/0010_shared_origin_links_aliases.sql` — 0006 again, but also matching `projects.aliases`, so notes harvested from a fork link to the upstream project's card; idempotent.
- `supabase/migrations/0011_secrets.sql` — `secrets` (ciphertext and metadata), `secret_vaults` (key check, one row per user) and the append-only `secret_access_log`; owner-only, no grants for `service_role`, no webhooks, not in realtime.
- `supabase/migrations/0013_provider_api_keys.sql` — `provider_api_keys`: users' own provider keys as ciphertext, no access for clients; read and written only by the Edge Functions.

</details>

## Rule for AI agents

All work with Cortex goes through the `brain_*` MCP tools (`brain mcp`). Never read `~/.config/cortex/*` or the Keychain directly: they hold the user's credentials. `brain whoami` shows the account without exposing tokens. Passwords, API keys and `.env` files go into [`brain secret`](packages/brain/README.md#secrets), never into notes or Quick Capture. See [`packages/brain/README.md`](packages/brain/README.md#credentials).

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

## License

[MIT](LICENSE)
