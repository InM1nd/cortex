# @cortex/mac

Tauri v2 menu bar app for macOS: global capture hotkey, offline outbox, Inbox triage, Harvest review,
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

- `main` (`index.html`, 1200×800, min 900×600): sidebar with Инбокс, Ревью Harvest, Заметки, Граф, Настройки.
  Closing hides it to the tray; «Выход» in the tray menu quits. Starts hidden when launched at login.
- `capture` (`capture.html`, 580×240, frameless, always on top, all Spaces): toggled by `⌥⇧Space`
  (configurable in Настройки). `⌘↵` always sends; `↵` sends unless toggled off (`⇧↵` newline); `Esc` hides.
  Mic (`MediaRecorder`, `audio/mp4` in WKWebView) and drag-and-drop / 📎 files up to 25 MB.

## Offline capture

The spotlight never needs the network or a live session. It queues into SQLite (`sqlite:cortex.db`
via `tauri-plugin-sql`; text, audio and files as base64 blobs) under `lastSignedInUserId`, which is
kept until an explicit sign-out. The main window owns the flush (on start, sign-in, `online`, focus,
the spotlight's `cortex://outbox-changed` event, the next backoff deadline and a 60 s safety tick).
An item uploads only when the same user has a valid session again; captures and attachments are
idempotent (`client_id` upsert, attachment row id).

## Layout

- `src/lib/` — platform-free logic with Vitest coverage: `outbox.ts` (sync engine + SQLite/memory
  stores), `auth.ts`, `wikilinks.ts`, `harvest.ts`, `graph.ts`, `noteSave.ts` (optimistic
  concurrency), `accept.ts` / `promotion.ts` (kept in sync with `apps/android`), `notes.ts` (Supabase
  queries), `tauriBridge.ts` (no-ops outside Tauri).
- `src/views/`, `src/components/`, `src/state/` — UI.
- `src-tauri/` — Rust shell: tray, global shortcut, window lifecycle, commands
  `update_global_shortcut`, `hide_capture_window`, `show_main_window`.

## Checks

```sh
pnpm --filter @cortex/mac typecheck && pnpm --filter @cortex/mac test && pnpm --filter @cortex/mac build
cd src-tauri && cargo check && cargo test   # on macOS (Linux needs webkit2gtk-4.1 dev headers)
```
