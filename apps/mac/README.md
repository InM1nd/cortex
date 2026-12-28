# @cortex/mac

Tauri v2 menu bar app for macOS: global capture hotkey, offline outbox, one Review queue (captures + drafts from code),
notes editor (CodeMirror 6) and knowledge graph. React 19 + Vite + strict TypeScript; shared logic from
`@cortex/core`.

## Run

```sh
cp .env.example .env            # VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (editable later in the app)
pnpm install
pnpm --filter @cortex/mac tauri dev     # macOS: Rust ≥ 1.80 + Xcode CLT
pnpm --filter @cortex/mac tauri build   # → src-tauri/target/release/bundle/{macos,dmg}
pnpm --filter @cortex/mac dev           # browser-only preview (no hotkey/tray/SQLite; in-memory outbox)
```

## Windows

- `main` (`index.html`, 1200×800, min 900×600, overlay title bar): Review, Notes, Map, Settings, Secrets (`⌘1`–`⌘5`),
  `⌘K` command palette. Two skins over the same components, picked in Settings → Appearance and stored in
  `localStorage` (`cortex.ui.style`, default Console): **Desk** (floating cards, pill buttons) and **Console**
  (command bar + icon rail, mono metadata). Each has a light and a dark theme (default: Console dark, Desk light; or follow macOS) and
  an accent color (Settings → Appearance). Both live in `src/styles.css`; `⌘\` hides the sidebar in either.
  Drag the sidebar edge to resize it (180–420 px, saved per skin; double-click resets). Picking a project
  lists its notes plus "From this project in Shared" (Shared notes whose `source.repo_key` is that repo);
  Notes filters (type, tag, archived) sit in the Filter chip.
  Review shortcuts: `J`/`K` move, `↵` keep, `B` keep & send to board, `E` edit, `⌫` dismiss.
  UI copy is English (`src/labels.ts`); Android stays Russian.
- Demo data: `VITE_MOCK=1 pnpm tauri dev` swaps Supabase for an in-memory fake (`src/dev/`); dev builds only.
  Its secrets are fake; `?vault=locked|setup|wrong|refused|offline|empty` shows the other states of Secrets.
  Closing hides it to the tray; "Quit Cortex" in the tray menu quits. Starts hidden when launched at login.
- `capture` (`capture.html`, 580×240, frameless, always on top, all Spaces): toggled by `⌥⇧Space`
  (configurable in Settings). `⌘↵` always sends; `↵` sends unless toggled off (`⇧↵` newline); `Esc` hides.
  Mic (`MediaRecorder`, `audio/mp4` in WKWebView) and drag-and-drop / 📎 files up to 25 MB.

## Secrets

The same end-to-end encrypted secrets as [`brain secret`](../../packages/brain/README.md#secrets): list, reveal, copy,
add, edit, agent access, access log.

- **Key.** The Keychain item of the `brain` command on this Mac, so `brain secret init` or `unlock` is enough. A Mac
  without the key can be unlocked here with the recovery code; the app never creates a vault and never replaces a key.
  Only the default `~/.config/cortex` is supported, not `CORTEX_CONFIG_DIR` or `CORTEX_SECRET_BACKEND=file`. The Rust shell
  runs `/usr/bin/security`, which the item already trusts; the page turns the key into a non-extractable
  `CryptoKey`, and drops it on sign-out or when you leave the view.
- **Values** are fetched and decrypted one at a time, after the access log has the entry (client `mac-app`). They are
  hidden after 30 s, when the window is hidden and when you leave; unsaved input goes with them. Nothing is cached on disk,
  so Secrets needs a connection.
- **Copy** marks the value as concealed and local to this Mac, and clears the clipboard after 60 s or on quit, only if
  nothing else was copied since. It compares the clipboard's change count and never reads the clipboard.
- **Edits** are refused if the secret changed elsewhere since you opened it. The name is fixed after creation.


The spotlight never needs the network or a live session. It queues into SQLite (`sqlite:cortex.db`
via `tauri-plugin-sql`; text, audio and files as base64 blobs) under `lastSignedInUserId`, which is
kept until an explicit sign-out. The main window owns the flush (on start, sign-in, `online`, focus,
the spotlight's `cortex://outbox-changed` event, the next backoff deadline and a 60 s safety tick).
An item uploads only when the same user has a valid session again; captures and attachments are
idempotent (`client_id` upsert, attachment row id).

## Layout

- `src/lib/` — platform-free logic with Vitest coverage: `outbox.ts` (sync engine + SQLite/memory
  stores), `auth.ts`, `wikilinks.ts`, `harvest.ts`, `graph.ts`,
  `mapLayout.ts` + `mapPaint.ts` (Map: deterministic layouts, canvas painters), `noteSave.ts` (optimistic
  concurrency), `accept.ts` / `promotion.ts` (kept in sync with `apps/android`), `notes.ts` (Supabase
  queries), `tauriBridge.ts` (no-ops outside Tauri).
- `src/views/`, `src/components/`, `src/state/` — UI.
- `src-tauri/` — Rust shell: tray, global shortcut, window lifecycle, commands
  `update_global_shortcut`, `show_capture_window`, `hide_capture_window`, `show_main_window`, `copy_secret`,
  `vault_key_read`, `vault_key_create`. A window reaches only the commands its capability allows: add a new one to
  `COMMANDS` in `build.rs` and to `capabilities/main.json` or `capture.json`.

## Checks

```sh
pnpm --filter @cortex/mac typecheck && pnpm --filter @cortex/mac test && pnpm --filter @cortex/mac build
cd src-tauri && cargo check && cargo test   # on macOS (Linux needs webkit2gtk-4.1 dev headers)
```
