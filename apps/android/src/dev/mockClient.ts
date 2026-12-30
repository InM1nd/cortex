import { estimateTokens, type ProviderKeys, type TriageProvider } from "@cortex/core";
import type { Session } from "@supabase/supabase-js";
import type { CortexClient } from "../lib/supabase";
import { DEMO_EMAIL, DEMO_USER_ID, demoProposal, mockServerKeys, seedTables, type DemoTables, type Row } from "./mockData";

/**
 * In-memory stand-in for the Supabase client used by the browser demo. It implements only the
 * query-builder, auth, storage, functions and realtime calls the Android screens make, plus a fake
 * server pipeline (queued -> triaging -> proposed, promotions -> created) so flows feel live.
 */

export type MockNetwork = "online" | "syncing" | "offline" | "rejecting";

interface DbError {
  message: string;
  code: string;
}

const NETWORK_ERROR: DbError = { message: "Network request failed", code: "" };
const NOT_SINGLE: DbError = { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" };
const DUPLICATE: DbError = { message: "duplicate key value violates unique constraint", code: "23505" };
const REJECTED: DbError = { message: 'new row for relation "captures" violates check constraint "captures_size"', code: "23514" };

/** Tables whose writes the "syncing"/"rejecting" network modes hold back (the outbox upload path). */
const UPLOAD_TABLES = new Set(["captures", "attachments", "storage"]);

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class MockBackend {
  tables: DemoTables = seedTables();
  network: MockNetwork = "online";
  session: Session | null = demoSession();
  private releaseUploads: (() => void)[] = [];
  private authListeners = new Set<(event: string, session: Session | null) => void>();
  private channels = new Set<MockChannel>();
  private timers = new Set<ReturnType<typeof setTimeout>>();

  setNetwork(mode: MockNetwork): void {
    this.network = mode;
    if (mode !== "syncing") {
      for (const release of this.releaseUploads.splice(0)) release();
    }
  }

  /** Resolves with an error when the simulated network refuses the call. */
  async gate(table: string, write: boolean): Promise<DbError | null> {
    if (this.network === "offline") {
      await delay(120);
      return NETWORK_ERROR;
    }
    if (write && UPLOAD_TABLES.has(table)) {
      if (this.network === "syncing") await new Promise<void>((resolve) => this.releaseUploads.push(resolve));
      // Re-read: the mode may have changed while the upload was held.
      const now = this.network as MockNetwork;
      if (now === "rejecting" && table === "captures") return REJECTED;
      if (now === "offline") return NETWORK_ERROR;
    }
    await delay(40);
    return null;
  }

  rows(table: string): Row[] {
    this.tables[table] ??= [];
    return this.tables[table];
  }

  later(ms: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }

  emit(table: string): void {
    for (const channel of this.channels) channel.fire(table);
  }

  addChannel(channel: MockChannel): void {
    this.channels.add(channel);
  }

  removeChannel(channel: MockChannel): void {
    this.channels.delete(channel);
  }

  setSession(next: Session | null): void {
    this.session = next;
    for (const listener of this.authListeners) listener(next ? "SIGNED_IN" : "SIGNED_OUT", next);
  }

  onAuth(listener: (event: string, session: Session | null) => void): () => void {
    this.authListeners.add(listener);
    return () => this.authListeners.delete(listener);
  }

  /** Server-side effects of a write, as the real triggers/functions would do them. */
  afterWrite(table: string, row: Row, previous: Row | null): void {
    if (table === "captures" && row.status === "queued" && previous?.status !== "queued") this.runPipeline(String(row.id));
    if (table === "promotions" && previous === null) this.runPromotion(String(row.id));
    if (table === "attachments" && previous === null && row.status === "queued") {
      this.later(1500, () => this.patch("attachments", String(row.id), { status: "ready" }));
    }
  }

  patch(table: string, id: string, fields: Row): void {
    const row = this.rows(table).find((r) => r.id === id);
    if (!row) return;
    Object.assign(row, fields, { updated_at: new Date().toISOString() });
    this.emit(table);
  }

  private runPipeline(id: string): void {
    const row = this.rows("captures").find((r) => r.id === id);
    if (!row) return;
    const audio = row.kind === "audio";
    this.later(900, () => this.patch("captures", id, { status: audio ? "transcribing" : "triaging", error: null }));
    if (audio) {
      this.later(2100, () =>
        this.patch("captures", id, {
          status: "triaging",
          transcript: typeof row.transcript === "string" && row.transcript ? row.transcript : "Voice note recorded in the browser preview: check the release checklist before tagging.",
        }),
      );
    }
    this.later(audio ? 3600 : 2600, () => {
      const current = this.rows("captures").find((r) => r.id === id);
      if (!current || current.status === "discarded") return;
      const text = String(current.transcript ?? current.raw_text ?? "");
      this.patch("captures", id, { status: "proposed", proposal: demoProposal(text) });
    });
  }

  private runPromotion(id: string): void {
    this.later(1200, () => this.patch("promotions", id, { status: "claimed", claimed_at: new Date().toISOString() }));
    this.later(2600, () =>
      this.patch("promotions", id, { status: "created", card_status: "backlog", completed_at: new Date().toISOString() }),
    );
  }
}

function demoSession(): Session {
  return {
    access_token: "demo-access-token",
    refresh_token: "demo-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: DEMO_USER_ID,
      email: DEMO_EMAIL,
      aud: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: new Date().toISOString(),
    },
  } as Session;
}

/** Splits `a, b(c, d), e` at top-level commas. */
function splitColumns(columns: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of columns) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** `source->>repo_key` (PostgREST JSON text path) or a plain column. */
function columnValue(row: Row, column: string): unknown {
  const path = /^(\w+)->>(\w+)$/.exec(column);
  if (!path) return row[column];
  const value = (row[path[1] ?? ""] as Row | null | undefined)?.[path[2] ?? ""];
  return value === undefined || value === null ? null : String(value);
}

function project(backend: MockBackend, row: Row, columns: string): Row {
  const out: Row = {};
  for (const column of splitColumns(columns)) {
    const embed = /^(\w+)\((.*)\)$/.exec(column);
    const alias = /^(\w+):(.+)$/.exec(column);
    if (column === "*") Object.assign(out, row);
    else if (alias) out[alias[1] ?? ""] = structuredClone(columnValue(row, alias[2] ?? "") ?? null);
    else if (embed) {
      const [, relation = "", inner = ""] = embed;
      const related = backend.rows(relation).filter((r) => r.note_id === row.id);
      out[relation] = inner.trim() === "count" ? [{ count: related.length }] : related.map((r) => project(backend, r, inner));
    } else out[column] = structuredClone(row[column] ?? null);
  }
  return out;
}

type Filter = (row: Row) => boolean;

class MockQuery implements PromiseLike<{ data: unknown; error: DbError | null }> {
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private columns = "*";
  private returning = false;
  private payload: Row[] = [];
  private changes: Row = {};
  private conflict: string[] = [];
  private filters: Filter[] = [];
  private sorts: { column: string; ascending: boolean }[] = [];
  private offset = 0;
  private max: number | null = null;
  private mode: "many" | "single" | "maybe" = "many";

  constructor(
    private readonly backend: MockBackend,
    private readonly table: string,
  ) {}

  select(columns = "*") {
    if (this.op === "select") this.columns = columns;
    else {
      this.returning = true;
      this.columns = columns;
    }
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  upsert(rows: Row | Row[], options?: { onConflict?: string }) {
    this.op = "upsert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.conflict = options?.onConflict?.split(",").map((c) => c.trim()) ?? ["id"];
    return this;
  }
  update(changes: Row) {
    this.op = "update";
    this.changes = changes;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => columnValue(row, column) === value);
    return this;
  }
  is(column: string, value: null) {
    this.filters.push((row) => (row[column] ?? null) === value);
    return this;
  }
  /** Only `not(column, "is", null)`. */
  not(column: string, _operator: "is", value: null) {
    this.filters.push((row) => (row[column] ?? null) !== value);
    return this;
  }
  in(column: string, values: readonly unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  /** Only `col.eq.value,col.eq.value` (what fetchNoteDetail uses). */
  or(expression: string) {
    const terms = expression.split(",").map((term) => term.split(".eq."));
    this.filters.push((row) => terms.some(([column = "", value]) => row[column] === value));
    return this;
  }
  order(column: string, options: { ascending?: boolean } = {}) {
    this.sorts.push({ column, ascending: options.ascending ?? true });
    return this;
  }
  limit(count: number) {
    this.max = count;
    return this;
  }
  range(from: number, to: number) {
    this.offset = from;
    this.max = to - from + 1;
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

  then<A = { data: unknown; error: DbError | null }, B = never>(
    onFulfilled?: ((value: { data: unknown; error: DbError | null }) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.run().then(onFulfilled, onRejected);
  }

  private matches(row: Row): boolean {
    return this.filters.every((filter) => filter(row));
  }

  private async run(): Promise<{ data: unknown; error: DbError | null }> {
    const refused = await this.backend.gate(this.table, this.op !== "select");
    if (refused) return { data: null, error: refused };
    const result = this.write();
    if ("error" in result) return { data: null, error: result.error };
    if (this.op !== "select" && !this.returning) return { data: null, error: null };

    let rows = result.rows;
    if (this.sorts.length > 0) {
      rows = [...rows].sort((a, b) => {
        for (const { column, ascending } of this.sorts) {
          const order = String(a[column] ?? "").localeCompare(String(b[column] ?? "")) * (ascending ? 1 : -1);
          if (order !== 0) return order;
        }
        return 0;
      });
    }
    if (this.max !== null) rows = rows.slice(this.offset, this.offset + this.max);
    const data = rows.map((row) => project(this.backend, row, this.columns));
    if (this.mode === "many") return { data, error: null };
    if (data.length === 1) return { data: data[0], error: null };
    if (data.length === 0 && this.mode === "maybe") return { data: null, error: null };
    return { data: null, error: NOT_SINGLE };
  }

  private write(): { rows: Row[] } | { error: DbError } {
    const table = this.backend.rows(this.table);
    const now = new Date().toISOString();
    switch (this.op) {
      case "select":
        return { rows: table.filter((row) => this.matches(row)) };
      case "insert":
      case "upsert": {
        const written: Row[] = [];
        for (const input of this.payload) {
          const existing =
            this.op === "upsert"
              ? table.find((row) => this.conflict.every((column) => (column === "owner_id" ? true : row[column] === input[column])))
              : undefined;
          if (existing) {
            const previous = { ...existing };
            Object.assign(existing, input, { updated_at: now }, bumpVersion(this.table, existing, input));
            this.backend.afterWrite(this.table, existing, previous);
            written.push(existing);
            continue;
          }
          if (this.op === "insert" && duplicate(this.table, table, input)) return { error: DUPLICATE };
          const row = withDefaults(this.table, input, now);
          table.push(row);
          this.backend.afterWrite(this.table, row, null);
          written.push(row);
        }
        this.backend.emit(this.table);
        return { rows: written };
      }
      case "update": {
        const written = table.filter((row) => this.matches(row));
        for (const row of written) {
          const previous = { ...row };
          const trashOnly = this.table === "notes" && Object.keys(this.changes).every((key) => key === "deleted_at");
          Object.assign(row, this.changes, trashOnly ? {} : { updated_at: now }, bumpVersion(this.table, row, this.changes));
          this.backend.afterWrite(this.table, row, previous);
        }
        if (written.length > 0) this.backend.emit(this.table);
        return { rows: written };
      }
      case "delete": {
        const removed = table.filter((row) => this.matches(row));
        this.backend.tables[this.table] = table.filter((row) => !this.matches(row));
        if (removed.length > 0) this.backend.emit(this.table);
        return { rows: removed };
      }
    }
  }
}

function bumpVersion(table: string, row: Row, changes: Row): Row {
  if (table !== "notes") return {};
  // Like cortex_notes_before_write: trash/restore (`deleted_at` only) is not a new version.
  if (Object.keys(changes).every((key) => key === "deleted_at")) return {};
  const body = typeof changes.body_md === "string" ? { token_estimate: estimateTokens(changes.body_md) } : {};
  return { version: Number(row.version ?? 1) + 1, ...body };
}

function duplicate(table: string, rows: Row[], input: Row): boolean {
  if (table === "projects") return rows.some((row) => row.key === input.key);
  if (input.id !== undefined) return rows.some((row) => row.id === input.id);
  if (table === "links") return rows.some((row) => row.from_id === input.from_id && row.to_id === input.to_id && row.kind === input.kind);
  return false;
}

function withDefaults(table: string, input: Row, now: string): Row {
  const base: Row = { owner_id: DEMO_USER_ID, created_at: now, updated_at: now };
  const id = input.id ?? crypto.randomUUID();
  switch (table) {
    case "captures":
      return { ...base, id, status: "queued", transcript: null, proposal: null, error: null, retry_count: 0, raw_text: null, audio_path: null, ...input };
    case "notes":
      return {
        ...base,
        id,
        status: "active",
        reuse_status: null,
        origin: "manual",
        source: {},
        stale: false,
        tags: [],
        summary: "",
        body_md: "",
        version: 1,
        content_hash: null,
        dedupe_key: null,
        capture_id: null,
        deleted_at: null,
        ...input,
        token_estimate: estimateTokens(String(input.body_md ?? "")),
      };
    case "attachments":
      return { ...base, id, status: "queued", summary: null, error: null, note_id: null, ...input };
    case "promotions":
      return { ...base, id, status: "pending", card_id: null, card_status: null, error: null, claimed_at: null, completed_at: null, ...input };
    case "projects":
      return { ...base, aliases: [], summary: null, stack: [], tabula_entry_path: null, ...input };
    default:
      return { ...base, ...input };
  }
}

class MockChannel {
  private handlers: { table: string; callback: () => void }[] = [];

  constructor(private readonly backend: MockBackend) {}

  on(_type: string, filter: { table?: string }, callback: () => void) {
    this.handlers.push({ table: filter.table ?? "*", callback });
    return this;
  }
  subscribe() {
    this.backend.addChannel(this);
    return this;
  }
  fire(table: string): void {
    for (const handler of this.handlers) if (handler.table === table || handler.table === "*") handler.callback();
  }
}

function search(backend: MockBackend, body: Row) {
  const words = String(body.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const types = body.types as string[] | undefined;
  const statuses = body.statuses as string[] | undefined;
  const projectKey = body.project_key as string | null;
  return backend
    .rows("notes")
    .filter((note) => note.deleted_at == null && (!statuses || statuses.includes(String(note.status))))
    .filter((note) => !types || types.includes(String(note.type)))
    .filter((note) => projectKey === null || note.project_key === projectKey || (body.include_shared === true && note.project_key === "_shared"))
    .map((note) => {
      const haystack = `${String(note.title)} ${String(note.summary)} ${String(note.body_md)} ${(note.tags as string[]).join(" ")}`.toLowerCase();
      const score = words.reduce((sum, word) => sum + (haystack.includes(word) ? 1 : 0), 0);
      return { note, score };
    })
    .filter(({ score }) => score === words.length && score > 0)
    .sort((a, b) => b.score - a.score || String(b.note.updated_at).localeCompare(String(a.note.updated_at)))
    .map(({ note, score }) => ({
      id: note.id,
      project_key: note.project_key,
      slug: note.slug,
      type: note.type,
      title: note.title,
      summary: note.summary,
      status: note.status,
      stale: note.stale,
      token_estimate: note.token_estimate,
      tags: note.tags,
      score,
      updated_at: note.updated_at,
    }));
}

/** The `provider-keys` function: keeps a status per provider and drops the key itself. */
function providerKeys(keys: ProviderKeys, body?: { provider?: TriageProvider; api_key?: string }): ProviderKeys {
  if (body?.provider) {
    keys[body.provider] = body.api_key ? { source: "user", hint: body.api_key.slice(-4), updated_at: new Date().toISOString() } : mockServerKeys()[body.provider];
  }
  return { ...keys };
}

export function createMockClient(backend: MockBackend): CortexClient {
  const keys: ProviderKeys = { ...mockServerKeys(), anthropic: { source: "user", hint: "ab12", updated_at: new Date().toISOString() } };
  const signIn = async (email: string) => {
    const refused = await backend.gate("auth", false);
    if (refused) return { data: { session: null, user: null }, error: refused };
    const session = demoSession();
    session.user.email = email || DEMO_EMAIL;
    backend.setSession(session);
    return { data: { session, user: session.user }, error: null };
  };

  const client = {
    from: (table: string) => new MockQuery(backend, table),
    rpc: async (name: string, args: { p_ids?: string[] } = {}) => {
      const refused = await backend.gate("rpc", true);
      if (refused) return { data: null, error: refused };
      if (name !== "cortex_delete_notes_forever") return { data: null, error: null };
      // Only notes already in Trash; links, attachments and promotions cascade like the real FKs.
      const gone = new Set(backend.rows("notes").filter((n) => n.deleted_at != null && args.p_ids?.includes(String(n.id))).map((n) => n.id));
      backend.tables.notes = backend.rows("notes").filter((n) => !gone.has(n.id));
      backend.tables.links = backend.rows("links").filter((l) => !gone.has(l.from_id) && !gone.has(l.to_id));
      for (const table of ["attachments", "promotions"]) backend.tables[table] = backend.rows(table).filter((r) => !gone.has(r.note_id));
      backend.emit("notes");
      return { data: gone.size, error: null };
    },
    channel: () => new MockChannel(backend),
    removeChannel: async (channel: MockChannel) => {
      backend.removeChannel(channel);
      return "ok";
    },
    functions: {
      async invoke(name: string, options: { body?: Row } = {}) {
        const refused = await backend.gate("functions", false);
        if (refused) return { data: null, error: refused };
        if (name === "transcribe") {
          await delay(2500); // long enough to see "Transcribing…"
          if (backend.network === "rejecting") {
            const context = new Response(JSON.stringify({ error: "transcription failed" }), { status: 502 });
            return { data: null, error: { message: "Edge Function returned a non-2xx status code", context } };
          }
          return { data: { text: "Demo transcript: check the pg_cron retry job before Friday." }, error: null };
        }
        if (name === "provider-keys") return { data: providerKeys(keys, options.body), error: null };
        if (name !== "search") return { data: null, error: { message: `Unknown function ${name}` } };
        return { data: { results: search(backend, options.body ?? {}) }, error: null };
      },
    },
    storage: {
      from: (_bucket: string) => ({
        async upload() {
          const refused = await backend.gate("storage", true);
          return { data: refused ? null : {}, error: refused };
        },
        async createSignedUrl(path: string) {
          const name = path.split("/").pop() ?? "file";
          const blob = new Blob([`Cortex demo attachment: ${name}\n\nFiles are not stored in the browser preview.`], { type: "text/plain" });
          return { data: { signedUrl: URL.createObjectURL(blob) }, error: null };
        },
      }),
    },
    auth: {
      async getSession() {
        return { data: { session: backend.session }, error: null };
      },
      onAuthStateChange(callback: (event: string, session: Session | null) => void) {
        const unsubscribe = backend.onAuth(callback);
        return { data: { subscription: { unsubscribe } } };
      },
      signInWithPassword: ({ email, password }: { email: string; password: string }) =>
        password ? signIn(email) : Promise.resolve({ data: { session: null, user: null }, error: { message: "Enter a password" } }),
      signUp: ({ email }: { email: string }) => signIn(email),
      async signInWithOtp() {
        return { data: {}, error: null };
      },
      verifyOtp: ({ email }: { email: string }) => signIn(email),
      async signOut() {
        backend.setSession(null);
        return { error: null };
      },
      async startAutoRefresh() {},
      async stopAutoRefresh() {},
    },
  };
  return client as unknown as CortexClient;
}
