// Seed rows for the dev mock (`VITE_MOCK=1`). Shapes follow packages/core/src/database.ts.
import { estimateTokens, type ProviderKeys } from "@cortex/core";

type Row = Record<string, unknown>;

const USER_ID = "00000000-0000-4000-8000-00000000a11c";
export const MOCK_USER = { id: USER_ID, email: "demo@cortex.dev", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const base = { owner_id: USER_ID };

const CORTEX = "inm1nd/cortex";
const T3 = "inm1nd/t3code-jcode";
const TABULA = "inm1nd/tabula";
/** Harvested project: title is the repo key, as Harvest leaves it; the UI shows "jobber". */
const JOBBER = "github.com/inm1nd/jobber";

interface NoteSeed {
  n: number;
  title: string;
  type: string;
  project: string | null;
  summary: string;
  body: string;
  tags: string[];
  hours: number;
  status?: string;
  reuse?: string;
  origin?: string;
  stale?: boolean;
  source?: Row;
  /** In Trash since this many hours ago. */
  trashedHours?: number;
}

const NOTES: NoteSeed[] = [
  {
    n: 1, title: "Offline-first capture outbox", type: "decision", project: CORTEX, hours: 3,
    summary: "Captures queue in SQLite under the last signed-in user and flush when a session is back.",
    tags: ["outbox", "offline", "sqlite"],
    body: "## Decision\nThe spotlight never needs network or a live session. Every capture goes to a local **SQLite** outbox first.\n\n## Why\n- Laptop wakes up offline with an expired JWT\n- Capture must take < 1 s, always\n\n## Consequences\n- Uploads are idempotent (`client_id` upsert)\n- Flush triggers: start, sign-in, `online`, focus, 60 s tick\n\nSee [[tauri-global-shortcut]] and [[supabase-rls-per-owner]].",
  },
  {
    n: 2, title: "Tauri global shortcut", type: "snippet", project: CORTEX, hours: 26,
    summary: "Register/unregister the capture hotkey and roll back to the previous one on failure.",
    tags: ["tauri", "rust", "hotkey"],
    body: "```rust\nlet next: Shortcut = shortcut.parse()?;\nif let Err(e) = manager.register(next) {\n    if let Some(prev) = previous { let _ = manager.register(prev); }\n    return Err(e.to_string());\n}\n```\n\nDefault: `⌥⇧Space`. Saved per-Mac in localStorage.",
  },
  {
    n: 3, title: "Supabase RLS per owner", type: "pattern", project: "_shared", hours: 72,
    summary: "Every table carries owner_id with a single `owner_id = auth.uid()` policy for all verbs.",
    tags: ["supabase", "postgres", "security"], source: { repo_key: CORTEX, path: "supabase/migrations/0001_init.sql" },
    body: "## Pattern\n```sql\ncreate policy owner_all on notes\n  using (owner_id = auth.uid())\n  with check (owner_id = auth.uid());\n```\n\n| Table | Policy |\n|---|---|\n| notes | owner_all |\n| captures | owner_all |\n| links | owner_all |",
  },
  {
    n: 4, title: "Triage prompt budget", type: "research", project: CORTEX, hours: 50,
    summary: "Measured token cost of triage with 20 related notes in context across three providers.",
    tags: ["llm", "triage", "cost"],
    body: "## Findings\n- Haiku: ~1.9k input tokens, 0.4 s\n- Sonnet: same input, 1.1 s, better link reasons\n- Gemini Flash: cheapest, misses `supersedes`\n\n## Recommendation\nDefault to **Sonnet** at medium effort; let the user override per capture.",
  },
  {
    n: 5, title: "Wikilink autocomplete ranking", type: "solution", project: CORTEX, hours: 30,
    summary: "Prefix on slug beats substring on title; same-project notes get a boost.",
    tags: ["codemirror", "search"],
    body: "Scores: exact slug 100, slug prefix 80, title prefix 60, substring 40, +10 same project.\n\nImplemented in `wikilinks.ts`, tested with Cyrillic titles too.",
  },
  {
    n: 6, title: "Ship Harvest batch review", type: "task", project: CORTEX, hours: 5,
    summary: "Group drafts by project, accept/reject all, confirm destructive batch actions.",
    tags: ["harvest", "ux"],
    body: "- [x] Group by project\n- [x] Optimistic removal\n- [ ] Undo for batch reject\n- [ ] Keyboard: `a` accept, `r` reject",
  },
  {
    n: 7, title: "Graph view idles at zero GPU", type: "rule", project: "_shared", hours: 96,
    summary: "Pause the force-graph render loop when the simulation cools and nobody is interacting.",
    tags: ["performance", "canvas"], source: { repo_key: CORTEX, path: "apps/mac/src/views/MapView.tsx" },
    body: "Rule: no animation frame runs while idle. Resume on pointer/wheel, pause 1.2 s after last input.",
  },
  {
    n: 8, title: "Voice capture from Quick Settings tile", type: "idea", project: "inm1nd/cortex", hours: 120,
    summary: "Android tile opens straight into recording; stop sends to the outbox.",
    tags: ["android", "voice"],
    body: "Tile → `cortex://capture?mode=voice`. Needs foreground service for long notes.",
  },
  {
    n: 9, title: "Thread board sync with Tandem", type: "decision", project: T3, hours: 40,
    summary: "Promotions are pulled by the Tandem connector, never pushed, so offline machines catch up.",
    tags: ["tandem", "board"],
    body: "## Decision\nCortex writes a `promotions` row; each Tandem environment claims rows for repos it holds.\n\nSee [[offline-first-capture-outbox]].",
  },
  {
    n: 10, title: "WSL worktree layout", type: "resource", project: T3, hours: 200,
    summary: "Where repos live on the remote PC and which one must never be touched.",
    tags: ["wsl", "infra"],
    body: "- Code: `~/code/<repo>`\n- `t3code-jcode` runs `tandem.service`, use `t3code-jcode-work` instead",
  },
  {
    n: 11, title: "Pane layout persistence", type: "solution", project: T3, hours: 60, stale: true,
    summary: "Persist split sizes per thread in local storage, keyed by thread id.",
    tags: ["ui", "layout"],
    body: "Stored as `{ [threadId]: number[] }`. Marked stale: the pane system was rewritten.",
  },
  {
    n: 12, title: "Tabula context budget", type: "pattern", project: TABULA, hours: 150,
    summary: "Fetch guide sections with --max-bytes instead of reading whole Markdown docs.",
    tags: ["tabula", "context"],
    body: "`tabula context . --files <paths> --max-bytes 4000`\n\nKeeps agent context small and cites exact sections.",
  },
  {
    n: 13, title: "Weekly review template", type: "template", project: "_shared", hours: 300,
    summary: "Friday checklist: inbox zero, harvest review, archive stale notes.",
    tags: ["review", "habit"],
    body: "## Weekly review\n- [ ] Inbox zero\n- [ ] Harvest review\n- [ ] Archive stale notes\n- [ ] Pick 3 notes to promote to the board",
  },
  {
    n: 14, title: "Read: Local-first software", type: "resource", project: null, hours: 400, trashedHours: 70,
    summary: "Ink & Switch essay on CRDTs and user ownership of data.",
    tags: ["reading", "local-first"],
    body: "https://www.inkandswitch.com/local-first/\n\n> You own your data, in spite of the cloud.",
  },
  {
    n: 15, title: "Пересмотреть тарифы на хранение аудио", type: "idea", project: null, hours: 10,
    summary: "Хранить аудио 30 дней по умолчанию, потом только транскрипт.",
    tags: ["storage", "audio"],
    body: "Сейчас аудио хранится вечно. 30 дней покрывают почти все повторные прослушивания.",
  },
  {
    n: 16, title: "Old electron prototype notes", type: "note", project: CORTEX, hours: 900, status: "archived",
    summary: "Why the first prototype used Electron and why we moved to Tauri.",
    tags: ["history"],
    body: "Bundle 180 MB vs 12 MB. Memory 400 MB vs 90 MB idle.",
  },
  {
    n: 17, title: "Cortex roadmap", type: "project", project: CORTEX, hours: 8,
    summary: "v0.2: English UI, mock mode, attachment OCR; v0.3: sharing.",
    tags: ["roadmap"],
    body: "## v0.2\n- English UI on Mac\n- Mock data mode for design review\n- Attachment OCR\n\n## v0.3\n- Shared projects",
  },
  // Finished board work: done notes stay as project history with a reuse outcome.
  {
    n: 18, title: "Retry wrapper for Supabase calls", type: "task", project: CORTEX, hours: 12, status: "done", reuse: "proven",
    summary: "Wrap PostgREST calls with backoff; landed in the outbox flush.",
    tags: ["outbox", "retry"],
    body: "- [x] Classify permanent errors\n- [x] Backoff with jitter\n- [x] Tests",
  },
  {
    n: 19, title: "Fix tray icon on dark menu bar", type: "task", project: CORTEX, hours: 20, status: "done", reuse: "unassessed",
    summary: "Template image so macOS tints the tray icon.",
    tags: ["macos"],
    body: "Set `icon_as_template(true)` on the tray builder.",
  },
  {
    n: 20, title: "Rename settings keys", type: "task", project: CORTEX, hours: 40, status: "done", reuse: "none",
    summary: "One-off migration of localStorage keys.",
    tags: [],
    body: "Moved `cortex.*` keys to the new names.",
  },
  {
    n: 21, title: "Retry wrapper for PostgREST", type: "snippet", project: "_shared", hours: 11, status: "draft", origin: "harvest",
    summary: "Reusable backoff wrapper proven in the Cortex outbox.",
    tags: ["retry", "proven"], source: { repo_key: CORTEX, path: "apps/mac/src/lib/outbox.ts" },
    body: "```ts\nawait withRetry(() => client.from(\"notes\").insert(row));\n```",
  },
  // Harvest drafts (origin=harvest, status=draft)
  {
    n: 31, title: "Outbox backoff schedule", type: "pattern", project: CORTEX, hours: 2, status: "draft", origin: "harvest",
    summary: "Exponential backoff 5 s → 15 min with jitter; permanent errors stop retrying.",
    tags: ["outbox"], source: { repo_key: CORTEX, path: "apps/mac/src/lib/outbox.ts", symbol: "nextWakeDelayMs", commit: "a80435c9e1" },
    body: "Permanent: Postgres `22/23/42/P0` classes and HTTP 400/403/404/413/415/422.",
  },
  {
    n: 32, title: "Signed updater artifacts", type: "solution", project: CORTEX, hours: 2, status: "draft", origin: "harvest",
    summary: "tauri-action publishes latest.json; URL rewritten to the public download path.",
    tags: ["ci", "updater"], source: { repo_key: CORTEX, path: ".github/workflows/release.yml", commit: "a80435c9e1" },
    body: "Ed25519 minisign key in repo secrets; pubkey in tauri.conf.json.",
  },
  {
    n: 33, title: "Capture window focus hand-off", type: "snippet", project: CORTEX, hours: 2, status: "draft", origin: "harvest",
    summary: "Hide the spotlight and give focus back to the previous app unless the workspace is open.",
    tags: ["macos", "focus"], source: { repo_key: CORTEX, path: "apps/mac/src-tauri/src/lib.rs", symbol: "hide_capture" },
    body: "```rust\n#[cfg(target_os = \"macos\")]\nlet _ = app.hide();\n```",
  },
  {
    n: 34, title: "Optimistic note save with version check", type: "pattern", project: CORTEX, hours: 3, status: "draft", origin: "harvest",
    summary: "update ... where version = $n; zero rows means someone else saved first.",
    tags: ["concurrency"], source: { repo_key: CORTEX, path: "apps/mac/src/lib/noteSave.ts" },
    body: "On conflict show both options: load theirs or overwrite with mine.",
  },
  {
    n: 35, title: "Thread transfer between machines", type: "solution", project: T3, hours: 20, status: "draft", origin: "harvest",
    summary: "Serialize thread state and replay it on the target environment.",
    tags: ["tandem"], source: { repo_key: T3, path: "apps/server/src/threads/transfer.ts", symbol: "transferThread", commit: "77fe1c2d00" },
    body: "Attachments are re-uploaded; tool results are kept as text.",
  },
  {
    n: 36, title: "Board card status mapping", type: "rule", project: T3, hours: 22, status: "draft", origin: "harvest",
    summary: "Map Tandem board columns to promotion card_status strings.",
    tags: ["board"], source: { repo_key: T3, path: "apps/server/src/board/status.ts" },
    body: "pending → Backlog, inProgress → In Progress, completed → Done.",
  },
  {
    n: 40, title: "Lease-based job claiming", type: "decision", project: JOBBER, hours: 40, origin: "harvest",
    summary: "Workers hold a 30 s lease and extend it; an expired lease returns the job without a reaper.",
    tags: ["queue", "go"], source: { repo_key: JOBBER, path: "internal/queue/claim.go", symbol: "Claim" },
    body: "No separate reaper: `claim` ignores live leases.",
  },
  {
    n: 41, title: "Exponential backoff with jitter", type: "pattern", project: "_shared", hours: 60, origin: "harvest",
    summary: "Delay doubles up to a cap with ±20% jitter so workers never retry in lockstep.",
    tags: ["retry", "go"], source: { repo_key: JOBBER, path: "internal/queue/retry.go", symbol: "backoff" },
    body: "```go\ndelay := min(base<<attempt, maxDelay)\n```",
  },
];

function slug(title: string) {
  return title.toLowerCase().replace(/[^a-z0-9а-яё]+/g, "-").replace(/^-|-$/g, "");
}

const LINKS: [number, number, string, string | null][] = [
  [1, 2, "relates", null],
  [1, 3, "relates", "Outbox uploads rely on owner RLS"],
  [9, 1, "derived_from", "Same offline-first reasoning"],
  [5, 2, "relates", null],
  [4, 17, "relates", null],
  [6, 17, "implements", null],
  [8, 1, "relates", "Android uses the same outbox"],
  [11, 10, "relates", null],
  [12, 3, "relates", null],
  [13, 6, "relates", null],
  [17, 1, "relates", null],
  [16, 17, "relates", null],
  [7, 5, "relates", null],
  [15, 4, "relates", "Retention affects triage audio reprocessing"],
  [9, 10, "relates", null],
  [21, 18, "implements", "Reusable artifact from completed task"],
  [2, 99, "relates", null], // dangling: target deleted
];

export function seedTables(): Record<string, Row[]> {
  const notes = NOTES.map((s) => ({
    ...base,
    id: id(s.n),
    project_key: s.project,
    slug: slug(s.title),
    type: s.type,
    title: s.title,
    summary: s.summary,
    body_md: s.body,
    tags: s.tags,
    status: s.status ?? "active",
    reuse_status: s.reuse ?? null,
    origin: s.origin ?? "capture",
    capture_id: null,
    source: s.source ?? {},
    stale: s.stale ?? false,
    dedupe_key: null,
    content_hash: null,
    token_estimate: estimateTokens(s.body),
    version: 1 + (s.n % 4),
    created_at: ago(s.hours + 48),
    updated_at: ago(s.hours),
    deleted_at: s.trashedHours === undefined ? null : ago(s.trashedHours),
  }));

  const captures: Row[] = [
    {
      ...base, id: id(201), client_id: id(301), source: "mac", kind: "text", audio_path: null, transcript: null,
      raw_text: "Tray menu should show the current shortcut and the number of queued captures, like Dropbox does.",
      status: "proposed", error: null, retry_count: 0, created_at: ago(0.3), updated_at: ago(0.2),
      proposal: {
        items: [
          {
            type: "idea", project_key: CORTEX, title: "Tray menu shows shortcut and queue size",
            summary: "Surface the current capture shortcut and the outbox count directly in the menu bar menu.",
            body_md: "## Idea\nTray menu items:\n- `Quick Capture (⌥⇧Space)`\n- `3 captures queued` (disabled, only when > 0)\n\n## Why\nThe outbox is invisible when the main window is closed.",
            tags: ["tray", "macos", "outbox"],
            links: [
              { note_id: id(1), kind: "relates", reason: "Shows outbox state from the offline-first design" },
              { note_id: id(2), kind: "relates", reason: "Displays the registered global shortcut" },
            ],
            confidence: 0.91,
          },
        ],
      },
    },
    {
      ...base, id: id(202), client_id: id(302), source: "android", kind: "audio", audio_path: "mock/voice.m4a", raw_text: null,
      transcript: "Two things. First, the harvest review needs an undo for reject all. Second, look into Gemini embeddings for Russian notes, search quality is weak there.",
      status: "proposed", error: null, retry_count: 0, created_at: ago(1.5), updated_at: ago(1.4),
      proposal: {
        items: [
          {
            type: "task", project_key: CORTEX, title: "Undo for Harvest “Reject all”",
            summary: "Batch reject is destructive; add a short undo window instead of only a confirm dialog.",
            body_md: "- [ ] Keep rejected ids for 10 s\n- [ ] Toast with **Undo**\n- [ ] Restore status `draft` on undo",
            tags: ["harvest", "ux"],
            links: [{ note_id: id(6), kind: "implements", reason: "Remaining item on the Harvest task" }],
            confidence: 0.88,
          },
          {
            type: "research", project_key: "_shared", title: "Embeddings quality for Russian notes",
            summary: "Compare Gemini and OpenAI embeddings on a Russian-language search benchmark.",
            body_md: "## Question\nWhy does hybrid search miss Russian notes?\n\n## Plan\n1. Build 30 query/answer pairs\n2. Compare recall@5",
            tags: ["search", "embeddings", "ru"],
            links: [],
            confidence: 0.74,
          },
        ],
      },
    },
    {
      ...base, id: id(205), client_id: id(305), source: "android", kind: "text", audio_path: null, transcript: null,
      raw_text: "New project Мурр: an app that logs cat purring. Needs a microphone meter and a weekly chart.",
      status: "proposed", error: null, retry_count: 0, created_at: ago(2), updated_at: ago(1.9),
      proposal: {
        items: [
          {
            type: "idea", project_key: null, new_project: { key: "murr", title: "Мурр" }, title: "Microphone meter for purring",
            summary: "Detect and log purring from the phone microphone.",
            body_md: "- Sample the microphone level\n- Save each purring session", tags: ["audio"], links: [], confidence: 0.84,
          },
          {
            type: "task", project_key: null, new_project: { key: "murr", title: "Мурр" }, title: "Weekly purring chart",
            summary: "Show minutes of purring per day for the last week.",
            body_md: "- [ ] Aggregate sessions per day\n- [ ] Draw the chart", tags: ["chart"], links: [], confidence: 0.8,
          },
        ],
      },
    },
    {
      ...base, id: id(203), client_id: id(303), source: "mac", kind: "text", audio_path: null, transcript: null,
      raw_text: "https://tauri.app/plugin/positioner/ — maybe use this to place the capture window near the tray icon",
      status: "triaging", proposal: null, error: null, retry_count: 0, created_at: ago(0.05), updated_at: ago(0.05),
    },
    {
      ...base, id: id(204), client_id: id(304), source: "share", kind: "text", audio_path: null, transcript: null,
      raw_text: "Article: Designing calm technology",
      status: "failed", proposal: null, error: "Triage timed out after 60 s (anthropic: overloaded)", retry_count: 3, created_at: ago(6), updated_at: ago(5.5),
    },
  ];

  const attachments: Row[] = [
    { ...base, id: id(401), note_id: id(4), capture_id: null, storage_path: "mock/triage-benchmark.pdf", filename: "triage-benchmark.pdf", mime: "application/pdf", bytes: 482_133, sha256: null, summary: "Benchmark tables for three providers: latency, cost per 1k captures, link precision.", extracted_text: null, status: "ready", error: null, created_at: ago(49), updated_at: ago(49) },
    { ...base, id: id(402), note_id: id(4), capture_id: null, storage_path: "mock/latency-chart.png", filename: "latency-chart.png", mime: "image/png", bytes: 88_420, sha256: null, summary: null, extracted_text: null, status: "processing", error: null, created_at: ago(0.1), updated_at: ago(0.1) },
    { ...base, id: id(403), note_id: id(4), capture_id: null, storage_path: "mock/raw-logs.zip", filename: "raw-logs.zip", mime: "application/zip", bytes: 3_204_551, sha256: null, summary: null, extracted_text: null, status: "failed", error: "Unsupported file type for extraction", created_at: ago(48), updated_at: ago(48) },
  ];

  const promotions: Row[] = [
    { ...base, id: id(501), note_id: id(6), environment_key: "wsl", project_key: CORTEX, status: "created", card_id: "card-1", card_status: "inProgress", error: null, created_at: ago(4), claimed_at: ago(4), completed_at: ago(3.9), updated_at: ago(1) },
    { ...base, id: id(502), note_id: id(4), environment_key: "macbook", project_key: CORTEX, status: "failed", card_id: null, card_status: null, error: "Board for inm1nd/cortex is archived", created_at: ago(30), claimed_at: ago(30), completed_at: null, updated_at: ago(30) },
    { ...base, id: id(503), note_id: id(18), environment_key: "wsl", project_key: CORTEX, status: "created", card_id: "card-2", card_status: "completed", error: null, created_at: ago(30), claimed_at: ago(30), completed_at: ago(29), updated_at: ago(12) },
    { ...base, id: id(504), note_id: id(5), environment_key: "wsl", project_key: CORTEX, status: "created", card_id: "card-3", card_status: "cancelled", error: null, created_at: ago(28), claimed_at: ago(28), completed_at: ago(27), updated_at: ago(6) },
    { ...base, id: id(505), note_id: id(2), environment_key: "imac", project_key: CORTEX, status: "pending", card_id: null, card_status: null, error: null, created_at: ago(2), claimed_at: null, completed_at: null, updated_at: ago(2) },
  ];

  return {
    notes,
    captures,
    attachments,
    promotions,
    links: LINKS.map(([from, to, kind, reason]) => ({ ...base, from_id: id(from), to_id: id(to), kind, reason, created_by: reason ? "llm" : "user", confirmed: true, created_at: ago(24) })),
    projects: [
      { key: "_shared", title: "Shared", aliases: [] },
      { key: CORTEX, title: "Cortex", aliases: ["cortex"], summary: "Personal knowledge base: voice capture, triage, notes and a link map across Mac and Android.", stack: ["tauri", "react", "supabase"] },
      { key: T3, title: "T3 Code", aliases: ["t3code"], summary: "Coding-agent workspace with threads, boards and linked machines.", stack: ["typescript", "electron"] },
      { key: TABULA, title: "Tabula", aliases: [] },
      { key: JOBBER, title: JOBBER, aliases: [] },
    ].map((p) => ({ ...base, summary: null, stack: [], tabula_entry_path: null, created_at: ago(1000), updated_at: ago(1000), ...p })),
    settings: [
      { ...base, triage_provider: "anthropic", triage_model: "claude-sonnet-5-5", triage_effort: "medium", transcribe_model: "whisper-1", embed_model: "gemini-embedding-001", audio_retention_days: 30, multi_speaker: false, updated_at: ago(100) },
    ],
    tandem_environments: [
      { ...base, environment_key: "macbook", label: "MacBook Pro", last_seen: ago(0.02) },
      { ...base, environment_key: "wsl", label: "Home PC (WSL)", last_seen: ago(0.05) },
      { ...base, environment_key: "imac", label: "Studio iMac", last_seen: ago(26) },
    ],
    project_environments: [
      { ...base, project_key: CORTEX, environment_key: "macbook", last_seen: ago(0.02) },
      { ...base, project_key: CORTEX, environment_key: "wsl", last_seen: ago(0.05) },
      { ...base, project_key: CORTEX, environment_key: "imac", last_seen: ago(26) },
      { ...base, project_key: T3, environment_key: "wsl", last_seen: ago(0.5) },
    ],
  };
}

/** What `provider-keys` reports without a custom key: the demo server has only a Gemini key. */
export function mockServerKeys(): ProviderKeys {
  const none = { source: "none", hint: null, updated_at: null } as const;
  return { gemini: { ...none, source: "server" }, anthropic: none, openai: none };
}
