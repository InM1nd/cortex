# @cortex/brain

`brain`: the Cortex CLI, MCP server (stdio) and read-only `.md` mirror. Node ≥ 22.18. It imports
`@cortex/core` as TypeScript source, which relies on Node's built-in type stripping.

```sh
pnpm --filter @cortex/brain build
ln -sf "$PWD/packages/brain/dist/cli.js" ~/.local/bin/brain
brain login --url https://cortex.example.ts.net:8443   # password or --otp; or set CORTEX_SUPABASE_URL
brain status
```

| Command | What it does |
| --- | --- |
| `brain login [--url] [--anon-key] [--email] [--password \| --otp]` | Stores the session (see [Credentials](#credentials)) and calls `ensure_user_defaults()` |
| `brain logout` | Removes the stored tokens and `config.json` from this machine |
| `brain whoami` | Account, server, credential store and token expiry; never the tokens |
| `brain status` | Session, credential store, server reachability and the repo key of the cwd |
| `brain mcp` | MCP server with the [tools](#mcp-tools) below (schemas ≤ 1400 tokens, see `tools.test.ts`) |
| `brain mirror [--watch] [--dir ~/brain]` | Writes the read-only mirror; `--watch` re-syncs on Realtime changes and exits 78 when the session needs `brain login` |
| `brain capture <text>` | Inbox capture (`source: mcp`) for LLM triage |
| `brain search <query> [--project <key\|*>] [--type] [--limit]` | Same output as `brain_search`, with the same offline fallback |
| `brain check [dir]` | Flags notes whose `source.path` no longer matches `source.blob_sha`, clears the flag when it matches again, reports `tabula check`, and records `.tabula/ENTRY.md` on the project card |

## MCP tools

**Rule for AI agents:** do all Cortex work through the `brain_*` MCP tools. Never read
`~/.config/cortex/*` or the Keychain item, and never call the Cortex REST API with a token taken
from them: they are the user's credentials.

| Tool | What it does |
| --- | --- |
| `brain_search` | Compact result lines for the current repo + `_shared` (`project: "*"` for all) |
| `brain_get` | Whole notes by id, with a `Connections:` list built from the `links` table |
| `brain_save` | Capture, or a note upserted by `dedupe_key`; also attachments and reuse outcomes |
| `brain_create_project` | Creates or updates a project (found by key or alias); `create_card` adds its hub note |
| `brain_update_status` | Moves notes to `draft`, `active`, `done` or `archived` |
| `brain_link` / `brain_unlink` | Adds or removes typed links, one in the top-level fields or many in `links` |
| `brain_get_graph` | Map of projects, hub notes and links |

`brain_save` details:

- `status` is `draft` or `active`. A new note defaults to `draft`; an update without `status` keeps
  the stored one, so re-saving an active note leaves it active.
- Every `[[slug]]` in `body_md` outside code becomes a `relates` link. A slug resolves to the note's
  own project, then `_shared`, then another project if only one has it. The reply lists slugs that
  were not found or are ambiguous.
- Links are only added, and a link with its own reason is never overwritten. `replace_links: true`
  also removes automatic links (`relates` with reason `wikilink` or none) that left the body.
- Do not write a "Connections" section by hand: `brain_get` and the mirror render it from `links`.

## Finished tasks and reuse

When a Tandem card is completed, its note becomes `done` with `reuse_status: unassessed`. Done
notes leave the live feed and `brain_search` (they stay in the mirror's `_done.md`). An agent
closes the loop with `brain_save`:

- `reuse: "proven"`, `derived_from: <task note id>`, `title`, `body_md`: saves the reusable
  artifact as a draft (default project `_shared`, tag `proven`) for Accept in Cortex Drafts, links
  it to the task (`implements`) and marks the task `proven`.
- `reuse: "none"`, `derived_from: <task note id>`: marks the task `none`; nothing else is written.

## Credentials

The access and refresh tokens are kept apart from the rest of the session:

| | Where |
| --- | --- |
| Tokens, macOS | Keychain, service `dev.inm1nd.cortex.brain`, one item per config directory |
| Tokens, Linux / WSL | `~/.config/cortex/.credentials` (0600, directory 0700) |
| Server URL, anon key, email, expiry | `~/.config/cortex/config.json` (0600) |

- `brain` uses `/usr/bin/security` and passes the tokens over stdin, so they never show up in `ps`.
- If the Keychain refuses a write (locked, headless, or tokens too long for `security`), `brain`
  falls back to `.credentials`; `brain whoami` shows which one is in use.
- `CORTEX_SECRET_BACKEND=file` turns the Keychain off. Set it for every `brain` process that shares
  the config directory, or for none, then run `brain login`.
- An existing `session.json` is migrated and deleted on first use. Restart `brain mcp` and
  `brain mirror --watch` processes started with an older version: they still look for that file.
- The Keychain keeps tokens out of plain files and backups. It does not isolate them from other
  programs of the same user, which can run `/usr/bin/security` too. Hence the rule for agents above.
- Error messages are redacted (JWTs, `Bearer …`, token fields) before they are printed or returned
  to an agent. Note bodies are returned unchanged.

## Sessions shared by many processes

Several `brain mcp` instances, harvest workers and `brain mirror --watch` can share one session.
GoTrue rotates refresh tokens and revokes the whole family when one is reused. So no Supabase
client refreshes on its own (`autoRefreshToken: false`). A refresh takes `session.lock`
(`O_EXCL`; a lock older than 15 s or held by a dead PID is broken). It then re-reads the
session and spends the refresh token only if the token still expires within 60 s. The new
tokens are stored first and `config.json` after them, each replaced atomically. Only a GoTrue answer that the refresh
token is dead (`refresh_token_not_found`, `refresh_token_already_used`, `invalid_grant`) means
"log in again": `brain` then exits 78 (`EX_CONFIG`). Rate limits, timeouts and 5xx count as offline
and keep the session. So does a locked Keychain.

`CORTEX_CONFIG_DIR` and `CORTEX_MIRROR_DIR` override the default paths.

## Mirror layout

```
~/brain/INDEX.md                      projects + active counts (≤ 10,000 bytes)
~/brain/<project>/_index.md           active notes, newest first (≤ 10,000 bytes)
~/brain/<project>/_done.md            done notes (project history, with reuse_status)
~/brain/<project>/_archive.md         archived notes
~/brain/<project>/<type>/<slug>.md    frontmatter + body + connections + attachments
~/brain/<project>/_assets/<filename>  ready attachments (skipped when sha256 matches)
~/brain/.cortex-mirror.json           files the mirror manages; only these are ever pruned
```

`--watch` listens to notes, projects and attachments. A change that only touches links reaches the
mirror with the next of those changes or a manual `brain mirror`.

`<project>` is the repo key without its host (`github.com/me/app` → `me-app`). Daemon templates:
`templates/cortex-mirror.service` (systemd user unit) and
`templates/dev.inm1nd.cortex.mirror.plist` (launchd).

Harvesting repos into Cortex: see [`harvest/HARVEST.md`](../../harvest/HARVEST.md).
