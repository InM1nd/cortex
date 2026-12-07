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
brain status           # session, server reachability, repo key of the cwd
```

Register the MCP server. It has 3 tools (`brain_search`, `brain_get`, `brain_save`), and their schemas
cost under 600 tokens.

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

**Global instruction.** Add this line to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (or
`AGENTS.md` for OpenCode):

```md
- **Cortex:** before solving a non-trivial problem, `brain_search` it (then `brain_get` only the ids you need); after solving something reusable, `brain_save` it as a draft (title, summary ≤160 chars, body_md ≤6000 bytes, `source` with repo_key/path/blob_sha).
```

The MCP server scopes searches to the repo in its working directory plus `_shared`.
`project: "*"` searches everything. When the server is unreachable (for example the PC is asleep),
search and get fall back to the local mirror `~/brain/`, and the output says `(offline mirror)`.

## Which repos

- Harvest your own repositories.
- **Skip repos you do not want in Cortex** (for example `acme/client-project`). Create no notes and no Tabula guide for them.
- **Tandem (fork):** harvest only files the fork owns (added or substantially rewritten in the fork).
  Leave the upstream code alone. Check with `git log --format=%an -- <path>` or
  `git diff upstream/main --stat`.

## Phase 1 — Map (plan gate)

Read; write nothing yet.

If you create the repo's project yourself (instead of letting `brain` register it), its title is the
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
     "title": "Retry with jitter",
     "summary": "Exponential backoff 2^n·base with ±20% jitter; caps at 5 attempts",
     "body_md": "…≤6000 bytes: what, when to use, the code, pitfalls…",
     "type": "snippet",
     "tags": ["network", "retry"],
     "source": { "repo_key": "github.com/me/app", "path": "src/retry.ts", "symbol": "retryWithJitter", "commit": "<sha>", "blob_sha": "<blob>" },
     "dedupe_key": "harvest:github.com/me/app:retry-with-jitter"
   }
   ```
   - `dedupe_key` is always `harvest:<repo_key>:<slug>`. A re-run updates the same note instead of
     duplicating it, and an unchanged note is left alone.
   - The tool saves the note as `status: draft` with `origin: harvest`. Nothing becomes active
     until you review it.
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
   Then link it to that repo's project card (the note with `type: "project"` and that `project_key`)
   with a `derived_from` link, shared note → card. Re-running
   `supabase/migrations/0006_shared_origin_links.sql` does this for every Shared note and is
   idempotent; without database access, insert the one row into `links` through the REST API:
   `{ "from_id": "<shared note id>", "to_id": "<project card id>", "kind": "derived_from", "created_by": "agent" }`.
2. Review the drafts in the Mac app under **«Ревью Harvest»**: accept (→ active), edit or discard,
   one batch per repo. Search only returns active notes, so nothing pollutes agents before review.
3. Refresh the read-only mirror if no daemon runs it: `brain mirror` (or install
   `packages/brain/templates/cortex-mirror.service` / `dev.inm1nd.cortex.mirror.plist` for
   `brain mirror --watch`).

## Checklist per repo

- [ ] Phase 1 plan approved (≤12 notes, ENTRY outline ≤10,000 bytes)
- [ ] All notes saved with `harvest:<repo_key>:<slug>` dedupe keys and full `source`
- [ ] No note body over 6000 bytes; no architecture dumps in Cortex
- [ ] `.tabula/ENTRY.md` on `docs/tabula-guide`; `tabula check .` reports current
- [ ] `tabula_entry_path` set on the project card
- [ ] Cross-repo patterns promoted to `_shared`, each with `source.repo_key` and a `derived_from` link to the origin project card
- [ ] Drafts reviewed in «Ревью Harvest»
