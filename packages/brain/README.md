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
| `brain logout` | Removes the stored tokens and `config.json` from this machine; the [vault key](#secrets) stays |
| `brain whoami` | Account, server, credential store and token expiry; never the tokens |
| `brain status` | Session, credential store, server reachability and the repo key of the cwd |
| `brain mcp` | MCP server with the [tools](#mcp-tools) below (schemas ≤ 1400 tokens, see `tools.test.ts`) |
| `brain mirror [--watch] [--dir ~/brain]` | Writes the read-only mirror; `--watch` re-syncs on Realtime changes and exits 78 when the session needs `brain login` |
| `brain capture <text>` | Inbox capture (`source: mcp`) for LLM triage |
| `brain search <query> [--project <key\|*>] [--type] [--limit]` | Same output as `brain_search`, with the same offline fallback |
| `brain check [dir]` | Flags notes whose `source.path` no longer matches `source.blob_sha`, clears the flag when it matches again, reports `tabula check`, and records `.tabula/ENTRY.md` on the project card |
| `brain secret <command>` | Encrypted passwords, API keys and `.env` files, see [Secrets](#secrets) |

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
| `brain_secret_list` | Names, projects and variable names of stored [secrets](#secrets); never values |
| `brain_secret_save` | Encrypts a file from the working directory; takes a `file_path`, never a value |
| `brain_secret_write` | Writes a secret to a git-ignored 0600 file; returns the path and variable names |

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

## Secrets

Passwords, API keys, `.env` and key files, encrypted on this device before they are stored. **Never put a
secret into a note or Quick Capture:** those are sent to an LLM, indexed for search and mirrored to
`~/brain` in plain text. Secrets live in tables of their own that none of this touches.

### Setup

```sh
brain secret init        # once per account, in a terminal; shows the recovery code
brain secret unlock      # on every other device, with the recovery code
brain secret recovery    # shows the code again on an unlocked device
```

- The recovery code *is* the vault key, in a form a person can type. Write it down or keep it in a
  password manager, not on the same computer. The server never receives it.
- **If you lose every unlocked device and the recovery code, the secrets cannot be recovered**, by anyone.
- `init` never replaces a vault, and nothing replaces a key that is already on the device.
- The key is in the macOS Keychain (service `dev.inm1nd.cortex.vault`), or in
  `~/.config/cortex/.vault-key-<id>` (0600) on Linux, WSL and with `CORTEX_SECRET_BACKEND=file`. There is
  no silent fallback from the Keychain to a file.
- `brain logout` keeps the key, because it may be the only copy, and prints where it is. Without a session it
  opens nothing. To retire a device, first check that you have the recovery code, then delete that item.

### Use

```sh
brain secret set prod-db-password --description "Production database"   # hidden prompt
printf %s "$TOKEN" | brain secret set ci-token                          # stdin
brain secret set app-env --file .env                                    # kind env: variable names stay visible
brain secret list
brain secret run app-env PGPASSWORD=prod-db-password -- npm start
brain secret write app-env --to .env [--force]
brain secret show app-env    # prints the value, for a person only; change it with `brain secret set`
brain secret log
```

- Kinds: `value` (one string, a final newline is dropped), `env` (a `.env` file) and `file` (anything else, up
  to 64 KB). `--file` picks `env` for `.env*` names and `file` otherwise; `--kind` overrides it.
- `run` takes env secrets by name and value secrets as `VAR=name`. It sets the variables for the command only,
  uses no shell, and passes on signals and the exit code.
- `run` masks the values as `***` in output that does not go straight to a person's terminal. Only the exact text
  is found: not base64, URL-encoded or JSON-escaped forms, and not `.env` values shorter than 4 bytes.
- `write` refuses symlinks, existing files without `--force`, and inside a git repository any path that is
  tracked or not ignored.
- `.env` files: quotes and multiline values work, `#` starts a comment only after a space, `$VAR` is not
  expanded. A line that is not `NAME=value` is an error.
- Everything needs the server. Neither values nor ciphertext are cached on disk.

In the Mac app, Secrets does the same with the same Keychain item, for the default config directory only. See
[`apps/mac/README.md`](../../apps/mac/README.md#secrets).

### Agents

Access is per secret and **off** for every new one. Turn it on in your own terminal with
`brain secret allow <name>`, off with `deny`, or with the switch in the Mac app. Without it an agent, script or pipe can see that the secret exists,
and `run`, `write` and replacing it are refused with a message that tells the agent to ask you. `allow`,
`rm`, `show`, `init`, `unlock` and `recovery` work only in an interactive terminal; terminals opened by a known coding
agent do not count.

An agent works like this: `brain_secret_list`, then `brain secret run … -- <command>` in its shell. To store a
credential it already has in a file, it calls `brain_secret_save` with the path, and tells you that the plain file is
still there. No MCP tool returns a value, changes access or deletes a secret.

### What this protects against

- **The server and its backups** hold AES-256-GCM ciphertext, padded to 256-byte steps, and plain metadata: name,
  project, kind, description, file name, variable names, access flag and the access log. `brain` rejects metadata that
  looks like a credential. Someone who controls the server cannot read values, but could change metadata (the access flag
  too), delete rows or bring back an older version.
- **Accidental exposure to a model**: values stay out of tool results, errors, logs and captured output.
- **Not a malicious agent on your computer.** Agents run as you: they can read the Keychain item or key file, fake a
  terminal, and a command they run with a secret can send it anywhere. Allow only what you would hand over, and prefer
  keys with narrow rights. The access log is written by the clients, so it is a record, not proof.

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
