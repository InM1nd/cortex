# Harvest playbook

Extract reusable knowledge from your repositories into Cortex with an agent (Claude Code, Codex or
OpenCode) that has the `brain` MCP server. One run covers one repository. You can run 3–4 workers in
parallel, one repo each: session refresh is lock-safe across processes.

Each repo produces two things:

- **Cortex notes**: small, self-contained, reusable items (snippets, patterns, decisions, rules,
  templates, solutions). An agent in *another* repo finds them with `brain_search`.
- **A repo Tabula guide** (`.tabula/ENTRY.md`): the map of *this* repo (layout, entry points,
  architecture). It stays in the repo and never goes into Cortex.

## 0. Setup (once per machine)

```sh
pnpm install && pnpm --filter @cortex/brain build
ln -sf "$PWD/packages/brain/dist/cli.js" ~/.local/bin/brain   # or any directory on PATH
brain login --url https://cortex.example.ts.net:8443   # or set CORTEX_SUPABASE_URL
brain whoami           # account, server, where the credentials are stored
brain status           # session, server reachability, repo key of the cwd
```

`brain login` keeps the tokens in the macOS Keychain, or in a 0600 file on Linux and WSL.

**Agents work with Cortex only through the `brain_*` MCP tools.** Never read `~/.config/cortex/*` or
the Keychain item, and never call the REST API with a token taken from them.

**Never save a secret** (password, API key, `.env` content) in a note or a capture, and never paste one into a tool
call. Tell the user, or store the file with `brain_secret_save` and use it through `brain secret run <name> -- <command>`.
Agents need the user's `brain secret allow <name>` first. See
[Secrets](../packages/brain/README.md#secrets).

Register the MCP server. It has 11 tools, and their schemas cost under 1400 tokens: `brain_search`,
`brain_get`, `brain_save`, `brain_create_project`, `brain_update_status`, `brain_link`,
`brain_unlink`, `brain_get_graph`, `brain_secret_list`, `brain_secret_save` and
`brain_secret_write`.

**Claude Code**

```sh
claude mcp add --scope user brain -- brain mcp
```

or in `~/.claude.json`:

```json
{ "mcpServers": { "brain": { "type": "stdio", "command": "brain", "args": ["mcp"] } } }
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.brain]
command = "brain"
args = ["mcp"]
```

**OpenCode** (`~/.config/opencode/opencode.json`)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": { "brain": { "type": "local", "command": ["brain", "mcp"], "enabled": true } }
}
```

**Global instruction.** Add these lines to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (or
`AGENTS.md` for OpenCode):

```md
- **Search before solving:** before a new project, architecture choice, or non-trivial feature, `brain_search` with 1–2 exact stack tokens + problem word (e.g. `supabase rls`, `expo offline`, `nextjs i18n`) — never generic queries like "best practices", never long phrases (FTS is AND; generic queries return nearest-neighbour noise from any stack). Use `type:"rule"`/`"template"` to narrow; similar past repos: `type:"project", project:"*"`. Outside a git repo pass `project:"_shared"`.
- **Gate on the line, not the body:** results always fill the limit and include other stacks. `brain_get` only ids whose title/summary `[stack]` prefix matches this repo's stack or says `any …`; ignore the rest silently. After get, drop the note if its `Skip when` matches.
- **Save reusable wins:** `brain_save` as draft: title starts with the stack token, summary `[stack tokens] imperative…` ≤160 chars, 3–6 lowercase tags (check the tags already in use, prefer them to new ones), body_md ≤6000 bytes, `source` with repo_key/path/blob_sha.
- **Cortex only through MCP:** use the `brain_*` tools for everything, including projects, statuses and links. Never read `~/.config/cortex/*` or the Keychain, never call the Cortex API directly.
- **Secrets:** never put a password, key or `.env` content into notes, captures or tool arguments. List with `brain_secret_list`, use with `brain secret run <env-secret> VAR=<value-secret> -- <command>`, store files with `brain_secret_save`. If access is off, ask the user to run `brain secret allow <name>`.
```

The MCP server scopes searches to the repo in its working directory plus `_shared`; outside a git
repo, to `_shared` only. `project: "*"` searches everything. When the server is unreachable (for
example the PC is asleep), or there is no session but a mirror exists, search and get fall back to
the local mirror `~/brain/`, and the output says `(offline mirror)`. Saving always needs the server.

## Which repos

- Harvest your own repositories.
- **Skip repos you do not want in Cortex** (for example `acme/client-project`). Create no notes and no Tabula guide for them.
- **Tandem (fork):** harvest only files the fork owns (added or substantially rewritten in the fork).
  Leave the upstream code alone. Check with `git log --format=%an -- <path>` or
  `git diff upstream/main --stat`.

## Note formats

### Project card (one per project, in Russian)

The card answers "what is this project" for someone who has never opened the repo. Its body is 300–500 tokens. Cortex
counts a token as 4 UTF-8 bytes, so that is 1200–2000 bytes, or about 700–1100 Cyrillic characters. `type: "project"`,
summary in Russian, 3–6 tags. Code, commands and names stay as they are.

```md
**Что это:** одно-два предложения: что делает и какую задачу решает.
**Для кого:** кто пользуется сейчас, кому ещё подходит.
**Стек:** языки, фреймворки, хранилище, где работает.
**Статус на ГГГГ-ММ-ДД:** идея | в работе | работает | заморожен; версия, что проверено, что нет.

## Ключевые решения
- Решение: почему так, от чего отказались. (3–5 пунктов)

## Риски
- Что может сломаться, чего не хватает, что нельзя трогать. (1–3 пункта)

## Переиспользуемое в _shared
- [[slug]]: что взять. Нет таких заметок: «пока нет».
```

- Always date the status. Take facts from the current default branch, not from the old card.
- A directory tour does not belong here: link to `.tabula/ENTRY.md`, and only if it is on the default branch.
- One active card per project. `brain_create_project` with `create_card: true` writes only a stub (summary, repository,
  stack), so fill it in afterwards.

### `_shared` note (in English)

| Field | Rule |
| --- | --- |
| `title` | Starts with the main stack token, no slashes: `typescript: retry with jitter`. Use `any:` when no stack is needed |
| `summary` | `[stack tokens] Imperative sentence…`, ≤160 characters including the prefix. `[any]` when it fits every stack |
| `tags` | 3–6, lowercase, with hyphens. See below |
| `body_md` | ≤6000 bytes: problem, solution or code, pitfalls, and a `**Skip when**` line |
| `source` | `repo_key`, `path`, `commit`, `blob_sha` |

- Agents decide from the title and summary alone whether to open a note. Without the `[stack]` prefix they skip it.
- `**Skip when**` names the concrete conditions in which the note does not apply (another version, another scale, a
  built-in option is enough). An agent drops the note when one matches.
- **Tags:** there is no fixed list. Look at the tags already in use and prefer them to new ones. Add a new tag only when
  no existing one fits, and never a synonym (`nodejs` and `node`). `brain_search` and `brain_get` do not show tags, but
  the mirror does:
  ```sh
  grep -h '^tags:' ~/brain/_shared/*/*.md | sed 's/^tags: \[//; s/\]$//' | tr ',' '\n' | tr -d ' "' | sort | uniq -c | sort -rn | head -60
  ```

## Audit `_shared` first

Do this before a round of harvesting. It is read-only: read the mirror `~/brain/_shared/` (refresh it with
`brain mirror`) and fetch notes with `brain_get`. Produce a list of actions, then **stop and wait for the user's
approval** before changing any note.

1. **Changed sources.** For each active note with a `source`, compare `blob_sha` with the file on the default branch. On a
   difference, read the diff and compare it with the note's text:
   - the advice or code in the note is now wrong or unsafe: **update**;
   - the source gained something reusable: **extend**;
   - the change does not touch what the note says: **refresh the source only** (`commit`, `blob_sha`).
2. **Duplicates.** For notes on the same topic choose **merge** (one covers the other: move the unique parts, add a
   `supersedes` link from the kept note, archive the other) or **link** (`relates`, when they solve different cases).
   Check existing links and archived notes first: the pair may already be settled.
3. **Format.** List the notes that miss the `[stack]` prefix, the `Skip when` line, English text, or 3–6 tags.
4. **Project cards.** List the cards that are missing, duplicated, outdated, or far outside 300–500 tokens.
5. **Ownership.** List notes taken from repos that are not the user's own. The user decides whether to keep them.

`brain check` is not read-only: it sets or clears the stale mark on live notes. During an audit compare hashes by hand:

```sh
git fetch origin
git rev-parse origin/main:<path>          # compare with the note's blob_sha
git diff <note commit> origin/main -- <path>
```

**Applying approved changes.** `brain_save` finds the note by `dedupe_key` and replaces all of its content, so:

- Pass every field again, including `type`, `project`, `tags` and `source`. An omitted field is reset, not kept.
- An update to an active note is live at once. Pass `status: "draft"` if it needs a review.
- The mirror and `brain_get` do not show the `dedupe_key`. If the answer says `saved` instead of `updated`, the key did
  not match and you made a second note: link it to the old one with `supersedes` and archive the old one, after the user
  agrees.

## Incremental run

Use this when the repo was harvested before. Ask "what changed since the last harvest", not "what is in the repo".

1. Find the starting point: the `commit` in the `source` of the repo's notes and card. Notes may have different commits;
   take the oldest one. If it is no longer in the history (a rebase), use the date of the last harvest.
2. Look only at the difference:
   ```sh
   git fetch origin
   git log --oneline <last commit>..origin/main
   git diff --stat <last commit> origin/main
   ```
3. Sort the result into four lists: notes to update (their source changed), new candidates, notes to archive (the source
   or the approach is gone), and card fields that are out of date (status, stack, decisions, risks).
4. Give the lists to the user as the Phase 1 plan, with the same approval gate. Nothing changed: say so and stop.
5. In Phase 2 reuse the same `dedupe_key`s and write the new `commit` and `blob_sha`, so the next run starts from here.

## Phase 1 — Map (plan gate)

Read; write nothing yet. If the repo was harvested before, follow [Incremental run](#incremental-run) instead of
mapping it from scratch.

If you create the repo's project yourself with `brain_create_project` (instead of letting `brain` register it), its title is the
repo name, the last segment of the repo key (`jobber` for `github.com/me/jobber`), never the full key.

1. Look at the structure: `git ls-files | head -200`, the manifests (`package.json`,
   `Cargo.toml`, `pyproject.toml`, …), the README, CI config and the entry points.
2. Find the key abstractions and anything reusable outside this repo:
   - configs (tsconfig, eslint, CI workflows, Dockerfiles, systemd/launchd units);
   - patterns (outbox, retry/backoff, optimistic concurrency, RLS policies, …);
   - solutions to non-obvious problems (with the *why*);
   - decisions (ADR-like: context → decision → consequences);
   - snippets and templates that you would copy into another project.
3. Run `brain_search` for each candidate topic, with `project: "*"`. Note any existing notes, so
   you update them or skip duplicates instead of creating new ones.
4. Output, then **stop and wait for the user's approval**:
   - **Extraction plan:** at most 8–12 high-signal notes. For each: slug, type, title, summary
     (≤160 chars), source path(s), and why it is reusable. Mark cross-repo candidates for `_shared`.
   - **Project card:** the full text by the [template](#project-card-one-per-project-in-russian), or the fields to change.
   - **`.tabula/ENTRY.md` outline** (the full file must stay ≤10,000 bytes): sections and the source
     files each section cites.

Do not proceed without approval. The user may cut, merge or retype items.

## Phase 2 — Extract

For each approved note:

1. Get the provenance:
   ```sh
   git rev-parse HEAD                 # commit
   git hash-object <path>             # blob_sha of the source file as it is now
   brain status                       # repo key (repo_key)
   ```
2. Call `brain_save` once per note:
   ```json
   {
     "title": "typescript: retry with jitter",
     "summary": "[typescript] Retry network calls with exponential backoff 2^n·base and ±20% jitter; stop after 5 attempts.",
     "body_md": "…≤6000 bytes: problem, the code, pitfalls…\n\n**Skip when** the client library already retries, or the call is not idempotent.",
     "type": "snippet",
     "tags": ["typescript", "retry", "network"],
     "source": { "repo_key": "github.com/me/app", "path": "src/retry.ts", "symbol": "retryWithJitter", "commit": "<sha>", "blob_sha": "<blob>" },
     "dedupe_key": "harvest:github.com/me/app:retry-with-jitter"
   }
   ```
   - Title, summary, tags and body follow [Note formats](#note-formats).
   - `dedupe_key` is `harvest:<repo_key>:<slug>` (`harvest:_shared:<slug>` for `_shared`, see Phase 3). A re-run updates the same note instead of
     duplicating it, and an unchanged note is left alone.
   - The tool saves a new note as `status: draft` with `origin: harvest`. Leave `status` out:
     nothing becomes active until the user reviews it. An update keeps the note's status, so
     re-harvesting an accepted note changes it in place; pass `status: "draft"` to send it back to
     review.
   - Mention related notes as `[[slug]]` in `body_md`. Each becomes a `relates` link; `[[…]]` inside
     code is ignored. Do not add a links section by hand, it is rendered from the links.
   - `body_md` ≤ 6000 UTF-8 bytes and `summary` ≤ 160 chars. The tool rejects larger values.
     Split a large topic into smaller notes, or link to the source path instead of pasting it.
3. **Never** paste architecture overviews, directory tours or whole docs into Cortex. They belong
   in `.tabula/ENTRY.md` (Phase 2b). A Cortex note must be useful when read alone in another repo.
4. Attach a file (a diagram or a PDF, ≤25 MB) with `file_path` on the same `brain_save` call
   only when the note cannot work without it.

`brain check` (run in the repo) compares each note's `blob_sha` with the current file and flags
notes as stale (⚠) when their source changes.

## Phase 2b — Repo Tabula guide

For your own repos only (skip any repos you excluded above; for Tandem, cover only the fork-owned files):

```sh
git switch -c docs/tabula-guide
tabula init --purpose "<one line: what this repo is for>" .   # if .tabula/ is missing
# write .tabula/ENTRY.md from the approved outline:
#   ≤10,000 bytes, relative links to source files, no secrets
tabula doctor .        # missing files, invalid links, size limits
tabula update .        # record source hashes
tabula check .         # must report "current"
git add .tabula && git commit -m "docs: add Tabula guide"
```

Then record the guide on the repo's Cortex `project` card (`tabula_entry_path: '.tabula/ENTRY.md'`):

```sh
brain check .          # sets tabula_entry_path when .tabula/ENTRY.md exists, prints tabula freshness
```

Do not push or open a PR unless the user asks.

## Phase 3 — Consolidate and review

1. When the same pattern shows up in two or more repos, save one generalized version with
   `project: "_shared"` and `dedupe_key: "harvest:_shared:<slug>"`. Keep the repo notes only if they
   add repo-specific detail; otherwise mention them in the shared note's body for later archiving.
   Keep `source.repo_key` on the shared note pointing at the repo it came from: the apps list it
   under that project ("From this project in Shared").
   Then link it to that repo's project card (`brain_get_graph` lists the card ids) with
   `brain_link`: `from_id` the shared note, `to_id` the card, `kind: "derived_from"`. If the repo has
   no card, `brain_create_project` with `create_card: true` adds one. To link every Shared note at
   once, run `supabase/migrations/0010_shared_origin_links_aliases.sql`: it matches `source.repo_key`
   against project keys and aliases, and re-running it is safe.
2. Review the drafts in the Mac app under **«Ревью Harvest»**: accept (→ active), edit or discard,
   one batch per repo. Drafts never show up in search, so nothing pollutes agents before review.
   Online search returns `active` and `proposed` notes (the offline mirror holds `active` only), so
   keep harvested notes `draft` until the batch is approved.
3. Refresh the read-only mirror if no daemon runs it: `brain mirror` (or install
   `packages/brain/templates/cortex-mirror.service` / `dev.inm1nd.cortex.mirror.plist` for
   `brain mirror --watch`).

## Checklist per repo

- [ ] `_shared` audited before this round; previously harvested repo: only the changes since the last harvest
- [ ] Phase 1 plan approved (≤12 notes, ENTRY outline ≤10,000 bytes)
- [ ] All notes saved with `harvest:<repo_key>:<slug>` dedupe keys and full `source`
- [ ] `_shared` notes in English with a `[stack]` summary, `Skip when` and 3–6 tags, existing tags first
- [ ] One active project card, in Russian, by the template, 300–500 tokens, with a dated status
- [ ] No note body over 6000 bytes; no architecture dumps in Cortex
- [ ] `.tabula/ENTRY.md` on `docs/tabula-guide`; `tabula check .` reports current
- [ ] `tabula_entry_path` set on the project card
- [ ] Cross-repo patterns promoted to `_shared`, each with `source.repo_key` and a `derived_from` link to the origin project card
- [ ] Drafts reviewed in «Ревью Harvest»
