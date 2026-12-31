import { estimateTokens, slugify, type ProviderKeys, type Tables, type TriageResult } from "@cortex/core";

/** Seed rows for the browser demo. Times are relative to page load so the day groups stay meaningful. */
export const DEMO_USER_ID = "d0000000-0000-4000-8000-0000000000aa";
export const DEMO_EMAIL = "demo@cortex.local";

const CORTEX = "github.com/inm1nd/cortex";
const TANDEM = "github.com/inm1nd/tandem";
const JOBBER = "github.com/inm1nd/jobber";

export type Row = Record<string, unknown>;

/** Project marks the demo starts with, so glyphs show up right away. */
export const DEMO_PROJECT_STYLES: Record<string, { icon?: string; hue?: number }> = {
  [CORTEX]: { icon: "i:cpu", hue: 250 },
  [TANDEM]: { icon: "i:board", hue: 300 },
};
export type DemoTables = Record<string, Row[]>;

const id = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function seedTables(now = Date.now()): DemoTables {
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const day = 24 * 60;
  const owner_id = DEMO_USER_ID;

  const projects: Tables<"projects">[] = [
    { key: "_shared", title: "Shared", aliases: [], summary: null, stack: [] },
    { key: CORTEX, title: "Cortex", aliases: ["cortex"], summary: "Second brain", stack: ["ts", "supabase"] },
    { key: TANDEM, title: "Tandem", aliases: ["tandem"], summary: "Agent board", stack: ["ts", "electron"] },
    // Harvest leaves the repo key as title; the UI shows "jobber".
    { key: JOBBER, title: JOBBER, aliases: ["jobber"], summary: "Job queue", stack: ["go"] },
  ].map((p) => ({ ...p, owner_id, tabula_entry_path: null, created_at: ago(90 * day), updated_at: ago(90 * day) }));

  const note = (
    n: number,
    minutesAgo: number,
    fields: Pick<Tables<"notes">, "project_key" | "type" | "title" | "summary" | "body_md" | "tags"> &
      Partial<Pick<Tables<"notes">, "status" | "reuse_status" | "origin" | "stale" | "source" | "version" | "deleted_at">>,
  ): Tables<"notes"> => ({
    id: id(n),
    owner_id,
    slug: fields.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    status: "active",
    reuse_status: null,
    origin: "capture",
    capture_id: null,
    source: {},
    stale: false,
    dedupe_key: `demo-${n}`,
    content_hash: null,
    token_estimate: estimateTokens(fields.body_md),
    version: 1,
    fts: null,
    embedding: null,
    created_at: ago(minutesAgo + 30),
    updated_at: ago(minutesAgo),
    deleted_at: null,
    ...fields,
  });

  const notes = [
    note(101, 18, {
      project_key: CORTEX,
      type: "pattern",
      title: "Outbox first, network second",
      summary: "Every capture lands in the local SQLite outbox before any upload, so a dead connection never loses a thought.",
      tags: ["offline", "outbox", "sync"],
      body_md: [
        "## Rule",
        "Write to the **local outbox** first, then let the sync engine upload with backoff.",
        "",
        "- Idempotent upsert on `(owner_id, client_id)`",
        "- Files live in the document dir, never the cache",
        "- Permanent errors park the item as `failed`",
        "",
        "```ts",
        "await engine.enqueue({ kind: \"text\", source, raw_text });",
        "void syncNow();",
        "```",
        "",
        "> A capture that waits is fine. A capture that vanishes is a bug.",
      ].join("\n"),
      source: { repo_key: CORTEX, path: "apps/android/src/lib/outboxSync.ts", symbol: "OutboxSyncEngine" },
      version: 3,
    }),
    note(102, 3 * 60, {
      project_key: TANDEM,
      type: "decision",
      title: "Promote notes to the board through a queue table",
      summary: "Promotions are rows the Tandem connector claims, not direct API calls, so phones never need a route to the desktop.",
      tags: ["adr", "tandem", "board"],
      body_md: [
        "# Context",
        "The phone cannot reach Tandem directly; the connector runs on the desktop.",
        "",
        "# Decision",
        "Insert into `promotions` with status `pending`. The connector claims it, creates the card and writes back `card_status`.",
        "",
        "1. `pending` → `claimed` → `created`",
        "2. Failures keep the error text for the UI",
        "",
        "See [Supabase realtime](https://supabase.com/docs/guides/realtime) for the change feed.",
      ].join("\n"),
    }),
    note(103, 26 * 60, {
      project_key: CORTEX,
      type: "task",
      title: "Debounce realtime bursts on the Inbox",
      summary: "Coalesce capture updates within 400 ms into a single reload; the pipeline emits three changes per capture.",
      tags: ["realtime", "perf"],
      body_md: [
        "- [x] Per-key trailing debounce",
        "- [ ] Measure reload count on a 10-capture burst",
        "  - [ ] On Wi-Fi, with **three** changes per capture and a title long enough to wrap",
        "  - [x] On LTE",
        "",
        "| Event | Burst | Reloads | Notes |",
        "| --- | :---: | ---: | --- |",
        "| `insert` | 10 | 1 | Coalesced by the trailing debounce |",
        "| `update` | 30 | **2** | Text \\| audio, see [[outbox-first-network-second|Outbox first]] |",
        "| `delete` | 1 | 1 | [Realtime docs](https://supabase.com/docs/guides/realtime) |",
        "",
        "`REALTIME_DEBOUNCE_MS = 400` matches the Mac workspace.",
      ].join("\n"),
    }),
    note(104, 30 * 60, {
      project_key: "_shared",
      type: "rule",
      title: "Never log raw capture text",
      summary: "Captures can hold passwords, addresses and medical notes. Logs get IDs and lengths only.",
      tags: ["privacy", "logging"],
      body_md: "Log `capture.id`, `kind`, byte length and status transitions.\n\n> If you need the text to debug, reproduce locally.",
      stale: true,
      source: { repo_key: CORTEX, path: "apps/android/src/lib/outboxSync.ts" },
    }),
    note(109, 5 * day, {
      project_key: "_shared",
      type: "pattern",
      title: "Exponential backoff with jitter",
      summary: "Retry delay doubles up to a cap with ±20% jitter so many workers never retry in lockstep.",
      tags: ["retry", "go"],
      body_md: "```go\ndelay := min(base<<attempt, maxDelay)\ndelay += time.Duration(rand.Int63n(int64(delay) / 5))\n```",
      source: { repo_key: JOBBER, path: "internal/queue/retry.go", symbol: "backoff" },
    }),
    note(105, 3 * day, {
      project_key: JOBBER,
      type: "idea",
      title: "Lease-based job claiming with heartbeats",
      summary: "Workers hold a 30 s lease and extend it; an expired lease returns the job to the queue without a reaper process.",
      tags: ["queue", "go"],
      body_md: "## Sketch\n\n```sql\nupdate jobs set lease_until = now() + interval '30 seconds'\nwhere id = $1 and worker = $2;\n```\n\nNo separate reaper: `claim` simply ignores live leases.",
    }),
    note(106, 4 * day, {
      project_key: CORTEX,
      type: "solution",
      title: "SecureStore chunking for Supabase sessions",
      summary: "SecureStore warns above 2 KB; a session is bigger. Split into 1800-byte chunks with a count key.",
      tags: ["android", "auth"],
      body_md: "Store `<key>.0..n-1` plus `<key>.n`. A missing chunk reads as signed out instead of a corrupt session.",
      source: { repo_key: CORTEX, path: "apps/android/src/lib/secureStorage.ts" },
    }),
    note(107, 12 * day, {
      project_key: TANDEM,
      type: "snippet",
      title: "Tail a Supabase function log",
      summary: "One-liner to follow edge function logs while testing triage.",
      tags: ["supabase", "cli"],
      body_md: "```sh\nsupabase functions logs triage --tail\n```",
      deleted_at: ago(2 * day),
    }),
    note(108, 20 * day, {
      project_key: null,
      type: "research",
      title: "On-device transcription vs. server Whisper",
      summary: "Server transcription wins on accuracy and battery for notes over 20 s; on-device only for instant previews.",
      tags: ["audio", "llm"],
      body_md: "## Findings\n\n- Server: better punctuation, no battery hit\n- On-device: instant, but drops domain terms\n\n**Verdict:** keep server-side, revisit for live captions.",
      status: "archived",
    }),
    // Finished board work: done notes stay as project history with a reuse outcome.
    note(110, 9 * 60, {
      project_key: CORTEX,
      type: "task",
      title: "Retry wrapper for Supabase calls",
      summary: "Wrap PostgREST calls with backoff; landed in the outbox flush.",
      tags: ["outbox", "retry"],
      body_md: "- [x] Classify permanent errors\n- [x] Backoff with jitter\n- [x] Tests",
      status: "done",
      reuse_status: "proven",
    }),
    note(111, 2 * day, {
      project_key: CORTEX,
      type: "task",
      title: "Fix share sheet title on Android 15",
      summary: "Intent extras changed; read EXTRA_SUBJECT first.",
      tags: ["android"],
      body_md: "Read `EXTRA_SUBJECT` before `EXTRA_TITLE`.",
      status: "done",
      reuse_status: "unassessed",
    }),
    note(112, 8 * 60, {
      project_key: "_shared",
      type: "snippet",
      title: "Retry wrapper for PostgREST",
      summary: "Reusable backoff wrapper proven in the Cortex outbox.",
      tags: ["retry", "proven"],
      body_md: "```ts\nawait withRetry(() => client.from(\"notes\").insert(row));\n```",
      status: "draft",
      origin: "harvest",
      source: { repo_key: CORTEX, path: "apps/android/src/lib/outboxSync.ts" },
    }),
  ];

  const attachments: Tables<"attachments">[] = [
    {
      id: id(201),
      note_id: id(101),
      filename: "outbox-states.png",
      mime: "image/png",
      bytes: 184_320,
      summary: "State diagram: pending, sending, failed.",
      status: "ready" as const,
    },
    {
      id: id(202),
      note_id: id(102),
      filename: "board-flow.pdf",
      mime: "application/pdf",
      bytes: 1_260_000,
      summary: null,
      status: "processing" as const,
    },
  ].map((a) => ({
    ...a,
    owner_id,
    capture_id: null,
    storage_path: `${owner_id}/${a.id}/${a.filename}`,
    sha256: null,
    extracted_text: null,
    error: null,
    fts: null,
    embedding: null,
    created_at: ago(60),
    updated_at: ago(60),
  }));

  const links: Tables<"links">[] = [
    { from_id: id(103), to_id: id(101), kind: "implements" as const },
    { from_id: id(106), to_id: id(101), kind: "relates" as const },
    { from_id: id(102), to_id: id(105), kind: "derived_from" as const },
    { from_id: id(101), to_id: id(104), kind: "supersedes" as const },
    { from_id: id(107), to_id: id(101), kind: "derived_from" as const },
    { from_id: id(101), to_id: id(108), kind: "relates" as const },
    { from_id: id(109), to_id: id(101), kind: "duplicates" as const },
    { from_id: id(112), to_id: id(110), kind: "implements" as const },
  ].map((l) => ({ ...l, owner_id, created_by: "llm" as const, confirmed: true, reason: null, created_at: ago(60) }));

  const promotions: Tables<"promotions">[] = [
    {
      id: id(301),
      owner_id,
      note_id: id(103),
      environment_key: "studio-mbp",
      project_key: CORTEX,
      status: "created",
      card_id: "card-42",
      card_status: "inProgress",
      error: null,
      created_at: ago(20 * 60),
      claimed_at: ago(20 * 60),
      completed_at: ago(20 * 60),
      updated_at: ago(20 * 60),
    },
    {
      id: id(302),
      owner_id,
      note_id: id(101),
      environment_key: "studio-mbp",
      project_key: CORTEX,
      status: "created",
      card_id: "card-57",
      card_status: "backlog",
      error: null,
      created_at: ago(2 * 60),
      claimed_at: ago(2 * 60),
      completed_at: ago(2 * 60),
      updated_at: ago(2 * 60),
    },
    {
      id: id(303),
      owner_id,
      note_id: id(102),
      environment_key: "studio-mbp",
      project_key: TANDEM,
      status: "claimed",
      card_id: null,
      card_status: null,
      error: null,
      created_at: ago(40),
      claimed_at: ago(39),
      completed_at: null,
      updated_at: ago(39),
    },
    {
      id: id(304),
      owner_id,
      note_id: id(110),
      environment_key: "studio-mbp",
      project_key: CORTEX,
      status: "created",
      card_id: "card-61",
      card_status: "completed",
      error: null,
      created_at: ago(day),
      claimed_at: ago(day),
      completed_at: ago(day),
      updated_at: ago(9 * 60),
    },
    {
      id: id(305),
      owner_id,
      note_id: id(105),
      environment_key: "studio-mbp",
      project_key: JOBBER,
      status: "created",
      card_id: "card-63",
      card_status: "cancelled",
      error: null,
      created_at: ago(3 * day),
      claimed_at: ago(3 * day),
      completed_at: ago(3 * day),
      updated_at: ago(day),
    },
    {
      id: id(306),
      owner_id,
      note_id: id(106),
      environment_key: "wsl-desktop",
      project_key: CORTEX,
      status: "pending",
      card_id: null,
      card_status: null,
      error: null,
      created_at: ago(90),
      claimed_at: null,
      completed_at: null,
      updated_at: ago(90),
    },
  ];

  const proposal = (items: TriageResult["items"]): TriageResult => ({ items });
  const capture = (
    n: number,
    minutesAgo: number,
    fields: Partial<Tables<"captures">> & Pick<Tables<"captures">, "status" | "kind" | "source">,
  ): Tables<"captures"> => ({
    id: id(n),
    owner_id,
    client_id: id(n + 500),
    raw_text: null,
    audio_path: null,
    transcript: null,
    proposal: null,
    error: null,
    retry_count: 0,
    created_at: ago(minutesAgo),
    updated_at: ago(minutesAgo),
    ...fields,
  });

  const captures = [
    capture(401, 1, {
      status: "triaging",
      kind: "audio",
      source: "android",
      transcript: "Remind me to check the APK signature step in CI before the next release.",
    }),
    capture(402, 5, {
      status: "proposed",
      kind: "audio",
      source: "android",
      transcript:
        "Idea for the capture screen: keep the record button as a hardware-style bar instead of a big red block, and show the timer in mono so it doesn't jitter.",
      proposal: proposal([
        {
          type: "idea",
          project_key: CORTEX,
          title: "Hardware-style record bar on Capture",
          summary: "Replace the big red block with a restrained instrument bar; tabular mono timer so digits never jitter.",
          body_md: "- Dark raised bar, vermilion dot only\n- `00:04` timer in tabular mono\n- Send voice stays the single primary action",
          tags: ["design", "capture"],
          links: [{ note_id: id(101), kind: "relates", reason: "Same capture flow" }],
          confidence: 0.86,
        },
      ]),
    }),
    capture(403, 42, {
      status: "proposed",
      kind: "text",
      source: "share",
      raw_text:
        "Jobber retries hammer the DB after an outage. Add jitter to the backoff. Also: write down why we chose leases over advisory locks.",
      proposal: proposal([
        {
          type: "task",
          project_key: JOBBER,
          title: "Add full jitter to retry backoff",
          summary: "After an outage every worker retries in lockstep; full jitter spreads the load.",
          body_md: "```go\nsleep := rand.Int63n(base << attempt)\n```",
          tags: ["queue", "reliability"],
          links: [],
          confidence: 0.91,
        },
        {
          type: "decision",
          project_key: JOBBER,
          title: "Leases over advisory locks",
          summary: "Leases survive connection drops and need no session affinity; advisory locks die with the connection.",
          body_md: "## Why\n\n- Poolers break session-level advisory locks\n- Leases are visible and debuggable in SQL",
          tags: ["adr", "queue"],
          links: [{ note_id: id(105), kind: "derived_from", reason: "Builds on the lease sketch" }],
          confidence: 0.78,
        },
      ]),
    }),
    capture(405, 60, {
      status: "proposed",
      kind: "text",
      source: "android",
      raw_text: "New project Мурр: an app that logs cat purring. Needs a microphone meter and a weekly chart.",
      proposal: proposal([
        {
          type: "idea",
          project_key: null,
          new_project: { key: "murr", title: "Мурр" },
          title: "Microphone meter for purring",
          summary: "Detect and log purring from the phone microphone.",
          body_md: "- Sample the microphone level\n- Save each purring session",
          tags: ["audio"],
          links: [],
          confidence: 0.84,
        },
        {
          type: "task",
          project_key: null,
          new_project: { key: "murr", title: "Мурр" },
          title: "Weekly purring chart",
          summary: "Show minutes of purring per day for the last week.",
          body_md: "- [ ] Aggregate sessions per day\n- [ ] Draw the chart",
          tags: ["chart"],
          links: [],
          confidence: 0.8,
        },
      ]),
    }),
    capture(404, 95, {
      status: "failed",
      kind: "audio",
      source: "android",
      error: "Transcription failed: audio track is empty (0.4 s)",
      retry_count: 3,
    }),
  ];

  const settings: Tables<"settings">[] = [
    {
      owner_id,
      triage_provider: "anthropic",
      triage_model: "claude-sonnet-5-5",
      triage_effort: "medium",
      transcribe_model: "whisper-1",
      embed_model: "text-embedding-3-small",
      audio_retention_days: 30,
      multi_speaker: false,
      updated_at: ago(7 * day),
    },
  ];

  const tandem_environments: Tables<"tandem_environments">[] = [
    { owner_id, environment_key: "studio-mbp", label: "Studio MacBook", last_seen: ago(4) },
    { owner_id, environment_key: "wsl-desktop", label: "WSL desktop", last_seen: ago(2 * day) },
  ];
  const project_environments: Tables<"project_environments">[] = [
    { owner_id, project_key: CORTEX, environment_key: "studio-mbp", last_seen: ago(4) },
    { owner_id, project_key: CORTEX, environment_key: "wsl-desktop", last_seen: ago(2 * day) },
    { owner_id, project_key: TANDEM, environment_key: "studio-mbp", last_seen: ago(4) },
  ];

  return {
    projects,
    notes,
    attachments,
    links,
    promotions,
    captures,
    settings,
    tandem_environments,
    project_environments,
  } as unknown as DemoTables;
}

/** A plausible single-item proposal for a capture typed in the demo. */
export function demoProposal(text: string): TriageResult {
  const clean = text.trim() || "Voice note";
  const firstLine = clean.split("\n")[0] ?? clean;
  const title = firstLine.length > 60 ? `${firstLine.slice(0, 57).trimEnd()}…` : firstLine;
  const isTask = /\b(todo|remind|fix|add|check|need to|must)\b/i.test(clean);
  return {
    items: [
      {
        type: isTask ? "task" : "idea",
        project_key: /cortex|capture|inbox|android/i.test(clean) ? CORTEX : null,
        new_project: /new project/i.test(clean) ? { key: slugify(title), title } : null,
        title,
        summary: clean.length > 140 ? `${clean.slice(0, 137).trimEnd()}…` : clean,
        body_md: clean,
        tags: isTask ? ["todo"] : ["idea"],
        links: [],
        confidence: 0.8,
      },
    ],
  };
}

/** What `provider-keys` reports without a custom key: the demo server has only a Gemini key. */
export function mockServerKeys(): ProviderKeys {
  const none = { source: "none", hint: null, updated_at: null } as const;
  return { gemini: { ...none, source: "server" }, anthropic: none, openai: none };
}
