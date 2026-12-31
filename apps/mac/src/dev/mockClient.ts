/**
 * Dev-only in-memory stand-in for Supabase, enabled with `VITE_MOCK=1 pnpm tauri dev`.
 * Covers exactly the query-builder subset `lib/notes.ts` / `lib/remote.ts` use, plus fake auth,
 * realtime, storage and a fake triage/attachment/promotion pipeline so the UI moves like the real
 * thing. Data resets on reload. Never imported unless the flag is set (see `lib/supabase.ts`).
 */
import { estimateTokens, slugify, type ProviderKeys, type TriageProvider } from "@cortex/core";
import type { CortexClient } from "../lib/supabase.ts";
import { MOCK_USER, mockServerKeys, seedTables } from "./mockData.ts";
import { mockVaultState, seedSecrets } from "./mockVault.ts";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string; code?: string } | null; count?: number | null };
type Listener = { table: string; cb: () => void };

const now = () => new Date().toISOString();
const clone = <T>(value: T): T => structuredClone(value);

const DEFAULTS: Record<string, () => Row> = {
  notes: () => ({
    id: crypto.randomUUID(), project_key: null, summary: "", body_md: "", tags: [], status: "active", reuse_status: null, origin: "manual",
    capture_id: null, source: {}, stale: false, dedupe_key: null, content_hash: null, version: 1, deleted_at: null,
  }),
  captures: () => ({
    id: crypto.randomUUID(), client_id: crypto.randomUUID(), source: "mac", raw_text: null, audio_path: null,
    transcript: null, status: "queued", proposal: null, error: null, retry_count: 0,
  }),
  attachments: () => ({
    id: crypto.randomUUID(), note_id: null, capture_id: null, sha256: null, summary: null, extracted_text: null,
    status: "processing", error: null,
  }),
  links: () => ({ created_by: "user", confirmed: true, reason: null }),
  promotions: () => ({ id: crypto.randomUUID(), status: "pending", card_id: null, card_status: null, error: null, claimed_at: null, completed_at: null }),
  projects: () => ({ aliases: [], summary: null, stack: [], tabula_entry_path: null }),
  secrets: () => ({ project_key: null, description: "", filename: null, env_names: [], agent_access: false }),
};
let logId = 1000;
DEFAULTS.secret_access_log = () => ({ id: ++logId });

/** Unique constraints that produce Postgres `23505` (createNote/accept retry on slug clashes). */
const UNIQUE: Record<string, string[][]> = {
  notes: [["id"], ["project_key", "slug"], ["dedupe_key"]],
  captures: [["id"], ["client_id"]],
  attachments: [["id"]],
  links: [["from_id", "to_id", "kind"]],
  projects: [["key"]],
  secrets: [["id"], ["name"]],
};

class MockDb {
  tables = seedTables();
  private listeners = new Set<Listener>();
  signedIn = true;
  /** Fake secrets are encrypted for real, which takes a moment. */
  ready = seedSecrets(this.tables);

  listen(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(table: string) {
    for (const l of this.listeners) if (l.table === table) setTimeout(l.cb, 0);
  }

  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }

  clash(table: string, row: Row, ignore?: Row): boolean {
    return (UNIQUE[table] ?? []).some((cols) =>
      this.rows(table).some((other) => other !== ignore && cols.every((c) => row[c] != null && other[c] === row[c])),
    );
  }

  create(table: string, input: Row): Row {
    const row: Row = { owner_id: MOCK_USER.id, created_at: now(), updated_at: now(), ...DEFAULTS[table]?.(), ...input };
    if (table === "notes") row.token_estimate = estimateTokens(String(row.body_md ?? ""));
    this.rows(table).push(row);
    this.afterWrite(table, row);
    return row;
  }

  patch(table: string, row: Row, patch: Row) {
    // Like cortex_notes_before_write: trash/restore (`deleted_at` only) moves neither version nor updated_at.
    if (table === "notes" && Object.keys(patch).every((key) => key === "deleted_at")) {
      Object.assign(row, patch);
      return;
    }
    Object.assign(row, patch, { updated_at: now() });
    if (table === "notes") {
      row.version = Number(row.version) + 1;
      row.token_estimate = estimateTokens(String(row.body_md ?? ""));
    }
    this.afterWrite(table, row, patch);
  }

  /** Fake server-side workers: triage, file processing, Tandem board sync. */
  private afterWrite(table: string, row: Row, patch?: Row) {
    if (table === "captures" && row.status === "queued" && (!patch || patch.status === "queued")) {
      const audio = row.kind === "audio";
      this.later(900, "captures", row, { status: audio ? "transcribing" : "triaging" });
      if (audio) this.later(2200, "captures", row, { status: "triaging", transcript: "Voice note (mock transcript): remember to compare Tauri tray menus with native NSMenu behaviour." });
      this.later(audio ? 3600 : 2400, "captures", row, { status: "proposed", proposal: proposalFor(String(row.transcript ?? row.raw_text ?? "")) });
    }
    if (table === "attachments" && row.status === "processing" && !patch) {
      this.later(2500, "attachments", row, { status: "ready", summary: `Mock summary of ${String(row.filename)}: key points extracted for search.` });
    }
    if (table === "promotions" && !patch) {
      this.later(1500, "promotions", row, { status: "claimed" });
      this.later(3500, "promotions", row, { status: "created", card_id: "card-mock", card_status: "backlog" });
    }
  }

  private later(ms: number, table: string, row: Row, patch: Row) {
    setTimeout(() => {
      // Retry/discard may have moved on; only advance rows still in the pipeline.
      if (table === "captures" && (row.status === "discarded" || row.status === "accepted")) return;
      Object.assign(row, patch, { updated_at: now() });
      this.emit(table);
      if (table !== "notes") this.emit("notes");
    }, ms);
  }
}

function proposalFor(text: string) {
  const title = text.split(/[.!?\n]/)[0]?.trim().slice(0, 80) || "Quick thought";
  return {
    items: [
      {
        type: /\b(todo|fix|need|must)\b/i.test(text) ? "task" : "idea",
        project_key: /tauri|mac|cortex/i.test(text) ? "inm1nd/cortex" : null,
        new_project: /new project/i.test(text) ? { key: slugify(title), title } : null,
        title,
        summary: text.slice(0, 150),
        body_md: `## Context\n${text}\n\n## Next step\n- [ ] Decide whether this is worth doing`,
        tags: ["capture", "mock"],
        links: [],
        confidence: 0.82,
      },
    ],
  };
}

/** Rows come back whole; only PostgREST JSON aliases like `origin_repo:source->>repo_key` need adding. */
function withAliases(row: Row, columns: string): Row {
  for (const [, alias = "", column = "", key = ""] of columns.matchAll(/(\w+):(\w+)->>(\w+)/g)) {
    const value = (row[column] as Row | null | undefined)?.[key];
    row[alias] = value === undefined || value === null ? null : String(value);
  }
  return row;
}

class Query implements PromiseLike<Result> {
  private filters: ((row: Row) => boolean)[] = [];
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private payload: Row[] = [];
  private changes: Row = {};
  private conflict: string[] = [];
  private ignoreDuplicates = false;
  private sorts: { col: string; asc: boolean }[] = [];
  private max = Infinity;
  private mode: "many" | "single" | "maybe" = "many";
  private head = false;
  private counted = false;
  private columns = "";

  constructor(
    private db: MockDb,
    private table: string,
  ) {}

  select(columns = "", options?: { count?: string; head?: boolean }) {
    this.columns = columns;
    this.head = options?.head === true;
    this.counted = options?.count !== undefined;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  upsert(rows: Row | Row[], options?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.op = "upsert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.conflict = options?.onConflict?.split(",").map((c) => c.trim()) ?? ["id"];
    this.ignoreDuplicates = options?.ignoreDuplicates === true;
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.changes = patch;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(col: string, value: unknown) {
    this.filters.push((row) => row[col] === value);
    return this;
  }
  is(col: string, value: null) {
    this.filters.push((row) => (row[col] ?? null) === value);
    return this;
  }
  /** Only `not(col, "is", null)`. */
  not(col: string, _op: "is", value: null) {
    this.filters.push((row) => (row[col] ?? null) !== value);
    return this;
  }
  in(col: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[col]));
    return this;
  }
  /** Only the `a.eq.x,b.eq.y` form. */
  or(expression: string) {
    const parts = expression.split(",").map((part) => {
      const [col = "", , ...rest] = part.split(".");
      return { col, value: rest.join(".") };
    });
    this.filters.push((row) => parts.some(({ col, value }) => String(row[col]) === value));
    return this;
  }
  order(col: string, options?: { ascending?: boolean }) {
    this.sorts.push({ col, asc: options?.ascending !== false });
    return this;
  }
  limit(count: number) {
    this.max = count;
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }

  then<A = Result, B = never>(onFulfilled?: ((value: Result) => A | PromiseLike<A>) | null, onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    // A little latency so loading states are visible but brief.
    return this.db.ready.then(() => new Promise<Result>((resolve) => setTimeout(() => resolve(this.run()), 60))).then(onFulfilled, onRejected);
  }

  private matching(): Row[] {
    return this.db.rows(this.table).filter((row) => this.filters.every((f) => f(row)));
  }

  private run(): Result {
    const unique = { message: "duplicate key value violates unique constraint", code: "23505" };
    let rows: Row[] = [];
    if (this.table.startsWith("secret") && mockVaultState() === "offline") return { data: null, error: { message: "TypeError: Load failed" } };
    if (this.op === "select") {
      rows = this.matching();
      if (this.head) return { data: null, error: null, count: rows.length };
    } else if (this.op === "insert") {
      for (const input of this.payload) {
        if (this.db.clash(this.table, input)) return { data: null, error: unique };
        rows.push(this.db.create(this.table, clone(input)));
      }
    } else if (this.op === "upsert") {
      for (const input of this.payload) {
        const existing = this.db.rows(this.table).find((row) => this.conflict.every((c) => (c === "owner_id" ? true : row[c] === input[c])));
        if (existing) {
          if (!this.ignoreDuplicates) this.db.patch(this.table, existing, clone(input));
          rows.push(existing);
        } else {
          if (this.db.clash(this.table, input)) return { data: null, error: unique };
          rows.push(this.db.create(this.table, clone(input)));
        }
      }
    } else if (this.op === "update") {
      rows = this.matching();
      for (const row of rows) this.db.patch(this.table, row, clone(this.changes));
    } else {
      rows = this.matching();
      this.db.tables[this.table] = this.db.rows(this.table).filter((row) => !rows.includes(row));
    }
    if (this.op !== "select") this.db.emit(this.table);

    if (this.sorts.length > 0) {
      const compare = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? a - b : String(a ?? "").localeCompare(String(b ?? "")));
      rows = [...rows].sort((a, b) => this.sorts.reduce((order, { col, asc }) => order || compare(a[col], b[col]) * (asc ? 1 : -1), 0));
    }
    rows = rows.slice(0, this.max).map((row) => withAliases(clone(row), this.columns));
    const count = this.counted ? rows.length : null;
    if (this.mode === "many") return { data: rows, error: null, count };
    if (rows.length === 1) return { data: rows[0], error: null, count };
    if (this.mode === "maybe" && rows.length === 0) return { data: null, error: null, count };
    return { data: null, error: { message: `expected 1 row, got ${rows.length}`, code: "PGRST116" } };
  }
}

function search(db: MockDb, body: { query: string; project_key: string | null; types?: string[]; statuses: string[] }) {
  const words = body.query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = db
    .rows("notes")
    .filter((n) => n.deleted_at == null && body.statuses.includes(String(n.status)))
    .filter((n) => body.project_key === null || n.project_key === body.project_key || n.project_key === "_shared")
    .filter((n) => !body.types || body.types.includes(String(n.type)))
    .map((n) => {
      const hay = `${String(n.title)} ${String(n.summary)} ${String(n.body_md)} ${(n.tags as string[]).join(" ")}`.toLowerCase();
      const score = words.filter((w) => hay.includes(w)).length / Math.max(words.length, 1);
      return { ...n, score };
    })
    .filter((n) => n.score > 0)
    .sort((a, b) => b.score - a.score);
  return { results: results.map(clone) };
}

/** The `provider-keys` function: keeps a status per provider and drops the key itself. */
function providerKeys(keys: ProviderKeys, body?: { provider?: TriageProvider; api_key?: string }): ProviderKeys {
  if (body?.provider) {
    keys[body.provider] = body.api_key ? { source: "user", hint: body.api_key.slice(-4), updated_at: new Date().toISOString() } : mockServerKeys()[body.provider];
  }
  return { ...keys };
}

export function createMockClient(): CortexClient {
  const db = new MockDb();
  const keys: ProviderKeys = { ...mockServerKeys(), anthropic: { source: "user", hint: "ab12", updated_at: now() } };
  const session = { access_token: "mock", refresh_token: "mock", expires_in: 3600, token_type: "bearer", user: MOCK_USER };
  const current = () => (db.signedIn ? session : null);
  let authListener: ((event: string, s: typeof session | null) => void) | null = null;
  const signIn = () => {
    db.signedIn = true;
    setTimeout(() => authListener?.("SIGNED_IN", session), 0);
    return { data: { session, user: MOCK_USER }, error: null };
  };

  const client = {
    from: (table: string) => new Query(db, table),
    rpc: async (name: string, args: { p_ids?: string[] }) => {
      if (name !== "cortex_delete_notes_forever") return { data: null, error: null };
      // Only notes already in Trash; links, attachments and promotions cascade like the real FKs.
      const gone = new Set(db.rows("notes").filter((n) => n.deleted_at != null && args.p_ids?.includes(String(n.id))).map((n) => n.id));
      db.tables.notes = db.rows("notes").filter((n) => !gone.has(n.id));
      db.tables.links = db.rows("links").filter((l) => !gone.has(l.from_id) && !gone.has(l.to_id));
      for (const table of ["attachments", "promotions"]) db.tables[table] = db.rows(table).filter((r) => !gone.has(r.note_id));
      db.emit("notes");
      return { data: gone.size, error: null };
    },
    functions: {
      invoke: async (name: string, options: { body?: unknown }) => {
        if (name === "transcribe") {
          await new Promise((resolve) => setTimeout(resolve, 2000)); // long enough to see "Transcribing…"
          return { data: { text: "Demo transcript: check the pg_cron retry job before Friday." }, error: null };
        }
        if (name === "provider-keys") return { data: providerKeys(keys, options.body as Parameters<typeof providerKeys>[1]), error: null };
        return name === "search" ? { data: search(db, options.body as Parameters<typeof search>[1]), error: null } : { data: null, error: { message: `mock: no function ${name}` } };
      },
    },
    storage: {
      from: () => ({
        upload: async () => ({ data: { path: "mock" }, error: null }),
        createSignedUrl: async () => ({ data: { signedUrl: "https://example.com/mock-attachment" }, error: null }),
      }),
    },
    auth: {
      getSession: async () => ({ data: { session: current() }, error: null }),
      onAuthStateChange: (cb: typeof authListener) => {
        authListener = cb;
        setTimeout(() => cb?.(db.signedIn ? "SIGNED_IN" : "SIGNED_OUT", current()), 0);
        return { data: { subscription: { unsubscribe: () => (authListener = null) } } };
      },
      signInWithPassword: async () => signIn(),
      signInWithOtp: async () => ({ data: {}, error: null }),
      verifyOtp: async () => signIn(),
      signOut: async () => {
        db.signedIn = false;
        setTimeout(() => authListener?.("SIGNED_OUT", null), 0);
        return { error: null };
      },
    },
    channel: () => {
      const subs: Listener[] = [];
      const offs: (() => void)[] = [];
      const channel = {
        on: (_type: string, filter: { table: string }, cb: () => void) => (subs.push({ table: filter.table, cb }), channel),
        subscribe: (cb?: (status: string) => void) => {
          subs.forEach((s) => offs.push(db.listen(s)));
          if (cb) setTimeout(() => cb("SUBSCRIBED"), 0);
          return channel;
        },
        unsubscribe: () => offs.forEach((off) => off()),
      };
      return channel;
    },
    removeChannel: async (channel: { unsubscribe(): void }) => (channel.unsubscribe(), "ok"),
  };
  return client as unknown as CortexClient;
}
