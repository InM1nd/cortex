import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_NOTE_BYTES,
  LinkKindSchema,
  MAX_SUMMARY_CHARS,
  NoteSourceSchema,
  NoteTypeSchema,
  SecretKindSchema,
  SHARED_PROJECT_KEY,
  extractWikilinks,
  formatSearchLine,
  packNotesWithinBudget,
  resolveWikilinkSlugs,
  slugify,
  trimFinalNewline,
  utf8ByteLength,
  type NoteStatus,
  type PackOmission,
} from "@cortex/core";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { NotLoggedInError } from "./auth.ts";
import { configDir, DEFAULT_GET_BYTES, errorMessage, OfflineError, redactSecrets } from "./config.ts";
import { connectionLine, projectDir, safeFileName, sortConnections, WIKILINK_REASON } from "./mirror.ts";
import { loadMirrorNotes, searchMirrorNotes, type MirrorNote } from "./offline.ts";
import { detectRepo, ensureProjectRegistered, repoKeys } from "./repo.ts";
import { readSecretFile, writeSecret } from "./secretFiles.ts";
import { clientLabel, formatSecret, savedLine, saveSecret, writtenLine, type SecretContext } from "./secrets.ts";
import { createVaultKeyStore, type VaultKeyStore } from "./secretStore.ts";
import { ConflictError, type AttachmentMeta, type BrainStore, type LinkDetailRow, type NoteDoc, type NoteGraphItem } from "./store.ts";

const str = { type: "string" };
const strings = { type: "array", items: str };
const bool = { type: "boolean" };
const linkKinds = { type: "string", enum: [...LinkKindSchema.options] };
const linkEnds = { from_id: str, to_id: str, kind: linkKinds };

/**
 * Advertised verbatim by `tools/list`. Every byte here is paid in every agent's context, so the
 * whole list must stay within 1400 tokens (asserted in tools.test.ts).
 */
export const TOOL_DEFINITIONS: Tool[] = [
  {
    name: "brain_search",
    description:
      'Search Cortex knowledge. Scope: current repo + _shared; project:"*" = all. Returns lines: id · type · project · title — summary (~tok).',
    inputSchema: {
      type: "object",
      properties: { query: str, project: str, type: str, limit: { type: "number" } },
      required: ["query"],
    },
  },
  {
    name: "brain_get",
    description: "Fetch whole notes by id with their connections, packed within max_bytes (default 16000); lists omitted ids.",
    inputSchema: {
      type: "object",
      properties: { ids: strings, max_bytes: { type: "number" } },
      required: ["ids"],
    },
  },
  {
    name: "brain_save",
    description:
      'Save to Cortex. raw_text: inbox capture for triage. title+summary(<=160 chars)+body_md(<=6000 bytes): note, upserted by dedupe_key; status defaults to draft for a new note, unchanged on update. [[slug]] in body_md becomes a relates link (no manual links section needed); replace_links also drops wikilinks no longer in the body. file_path: attach file <=25MB. Done task: reuse:"proven"+derived_from(task id)+title+body_md saves a reusable draft (default _shared) linked to it; reuse:"none"+derived_from marks no reuse.',
    inputSchema: {
      type: "object",
      properties: {
        title: str,
        summary: str,
        body_md: str,
        raw_text: str,
        type: { type: "string", enum: [...NoteTypeSchema.options] },
        status: { type: "string", enum: ["draft", "active"] },
        project: str,
        tags: strings,
        source: {
          type: "object",
          properties: { repo_key: str, path: str, symbol: str, commit: str, blob_sha: str },
        },
        dedupe_key: str,
        replace_links: bool,
        file_path: str,
        derived_from: str,
        reuse: { type: "string", enum: ["proven", "none"] },
      },
    },
  },
  {
    name: "brain_create_project",
    description:
      "Create or update a project (key: host/owner/repo). aliases: other repo keys, added to existing. create_card: also ensure its active type:project hub note.",
    inputSchema: {
      type: "object",
      properties: { key: str, title: str, summary: str, stack: strings, aliases: strings, create_card: bool },
      required: ["key", "title"],
    },
  },
  {
    name: "brain_update_status",
    description: "Set the status of notes by id.",
    inputSchema: {
      type: "object",
      properties: { ids: strings, status: { type: "string", enum: ["draft", "active", "done", "archived"] } },
      required: ["ids", "status"],
    },
  },
  {
    name: "brain_link",
    description: "Link notes by id: one link in the top-level fields, or many in links. Re-linking updates reason.",
    inputSchema: {
      type: "object",
      properties: {
        ...linkEnds,
        reason: str,
        confirmed: bool,
        links: {
          type: "array",
          items: {
            type: "object",
            properties: { ...linkEnds, reason: str, confirmed: bool },
            required: ["from_id", "to_id", "kind"],
          },
        },
      },
    },
  },
  {
    name: "brain_unlink",
    description: "Remove links, one or many as in brain_link. Without kind: every kind from from_id to to_id.",
    inputSchema: {
      type: "object",
      properties: {
        ...linkEnds,
        links: { type: "array", items: { type: "object", properties: linkEnds, required: ["from_id", "to_id"] } },
      },
    },
  },
  {
    name: "brain_get_graph",
    description:
      "Map of all projects or one: projects (aliases, note count, card id), hub notes by link count, links as from_slug -> [kind] -> to_slug (reason). hubs_only: only links between hubs. limit (default 50) caps hubs and links.",
    inputSchema: {
      type: "object",
      properties: { project: str, include_links: bool, hubs_only: bool, limit: { type: "number" } },
    },
  },
  {
    name: "brain_secret_list",
    description:
      "List stored secrets: metadata and variable names, never values. To use one, run in the shell: brain secret run <env-secret> VAR=<value-secret> -- <command>",
    inputSchema: { type: "object", properties: { project: str } },
  },
  {
    name: "brain_secret_save",
    description:
      "Encrypt a file from the working directory as a secret. Never pass a secret value to any tool, note or capture.",
    inputSchema: {
      type: "object",
      properties: {
        name: str,
        file_path: str,
        kind: { type: "string", enum: [...SecretKindSchema.options] },
        description: str,
        project: str,
      },
      required: ["name", "file_path"],
    },
  },
  {
    name: "brain_secret_write",
    description: "Write a secret to a git-ignored 0600 file and return only its path. Prefer brain secret run.",
    inputSchema: {
      type: "object",
      properties: { name: str, path: str, overwrite: bool },
      required: ["name", "path"],
    },
  },
];

export type ToolName =
  | "brain_search"
  | "brain_get"
  | "brain_save"
  | "brain_create_project"
  | "brain_update_status"
  | "brain_link"
  | "brain_unlink"
  | "brain_get_graph"
  | "brain_secret_list"
  | "brain_secret_save"
  | "brain_secret_write";

export interface ToolContext {
  cwd: string;
  mirrorDir: string;
  /** Connected store; throws `OfflineError` when unreachable, `NotLoggedInError` without a session. */
  store: () => Promise<BrainStore>;
  uuid?: () => string;
  /** This device's vault key; defaults to the one of the config directory. */
  vaultKeys?: (userId: string) => VaultKeyStore;
}

export type ToolResult = CallToolResult;

const text = (value: string, isError = false): ToolResult => ({
  content: [{ type: "text", text: value }],
  ...(isError ? { isError: true } : {}),
});

export const OFFLINE_NOTE = "(offline mirror)";

/**
 * Read-only tools fall back to the mirror: always when offline, and without a session only if a
 * mirror exists, so an agent with nothing local still sees "not logged in". Anything else rethrows.
 */
async function mirrorFallback(error: unknown, mirrorDir: string): Promise<MirrorNote[]> {
  if (error instanceof OfflineError) return loadMirrorNotes(mirrorDir);
  if (error instanceof NotLoggedInError) {
    const notes = await loadMirrorNotes(mirrorDir);
    if (notes.length > 0) return notes;
  }
  throw error;
}

// ---------------------------------------------------------------------------
// brain_search
// ---------------------------------------------------------------------------

const SearchArgs = z.object({
  query: z.string().max(2000),
  project: z.string().min(1).optional(),
  type: NoteTypeSchema.optional(),
  limit: z.number().int().min(1).max(50).default(10),
});

export async function brainSearch(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const args = SearchArgs.parse(input);
  const repo = args.project ? null : detectRepo(ctx.cwd);
  let mirror: MirrorNote[];
  try {
    const store = await ctx.store();
    // Outside a git repo the default scope is `_shared` only: never every project's private notes.
    const projectKey =
      args.project === "*"
        ? null
        : (args.project ?? (repo ? await ensureProjectRegistered(store, ctx.cwd) : SHARED_PROJECT_KEY));
    const results = await store.search({
      query: args.query,
      projectKey,
      ...(args.type ? { types: [args.type] } : {}),
      limit: args.limit,
    });
    return text(results.length === 0 ? "no results" : results.map(formatSearchLine).join("\n"));
  } catch (error) {
    mirror = await mirrorFallback(error, ctx.mirrorDir);
  }
  const projectKeys =
    args.project === "*"
      ? null
      : args.project
        ? [args.project]
        : repo
          ? [...repoKeys(repo), SHARED_PROJECT_KEY]
          : [SHARED_PROJECT_KEY];
  const hits = searchMirrorNotes(mirror, {
    query: args.query,
    projectKeys,
    type: args.type,
    limit: args.limit,
  });
  return text([OFFLINE_NOTE, ...(hits.length === 0 ? ["no results"] : hits.map(formatSearchLine))].join("\n"));
}

// ---------------------------------------------------------------------------
// brain_get
// ---------------------------------------------------------------------------

const GetArgs = z.object({
  ids: z.array(z.string().min(1)).min(1).max(50),
  max_bytes: z.number().int().min(500).max(100_000).default(DEFAULT_GET_BYTES),
});

interface Omitted {
  id: string;
  reason: string;
}

function attachmentLine(a: AttachmentMeta, dir: string, mirrorDir: string): string {
  // shortcut: duplicate filenames in one project get a `-<id8>` suffix in the mirror that this path does not show.
  const local = join(mirrorDir, dir, "_assets", safeFileName(a.filename));
  return `- ${a.filename} (${a.mime})${a.summary ? ` — ${a.summary.replace(/\s+/g, " ").trim()}` : ""} · ${local}`;
}

/** A hub can have hundreds of links; without a cap they would push the note itself over `max_bytes`. */
const MAX_CONNECTIONS = 25;

export function renderNoteForAgent(
  note: NoteDoc,
  attachments: readonly AttachmentMeta[],
  mirrorDir: string,
  links: readonly LinkDetailRow[] = [],
): string {
  const parts = [`## ${note.title}`, formatSearchLine(note), "", note.body_md.trimEnd()];
  if (links.length > 0) {
    // The neighbour's id lets the agent brain_get or brain_unlink it.
    const lines = sortConnections(links).map(
      (l) => `${connectionLine(l)}${l.confirmed ? "" : " (unconfirmed)"} · ${l.direction === "out" ? l.to_id : l.from_id}`,
    );
    parts.push("", "Connections:", ...lines.slice(0, MAX_CONNECTIONS));
    if (lines.length > MAX_CONNECTIONS) parts.push(`… ${lines.length - MAX_CONNECTIONS} more, see brain_get_graph`);
  }
  if (attachments.length > 0) {
    const dir = projectDir(note.project_key);
    parts.push("", "Attachments:", ...attachments.map((a) => attachmentLine(a, dir, mirrorDir)));
  }
  return parts.join("\n");
}

function renderMirrorNote(note: MirrorNote): string {
  return [`## ${note.title}`, formatSearchLine(note), "", note.body.trimEnd()].join("\n");
}

const omissionText = (o: PackOmission) => `${o.id} (${o.reason}, ${o.bytes} B)`;

/**
 * Whole notes only, output strictly within `maxBytes`: the omitted-ids footer is reserved from the
 * budget, growing the reservation until the footer fits.
 */
export function packForAgent(
  items: readonly { id: string; content: string }[],
  missing: readonly Omitted[],
  maxBytes: number,
): string {
  let reserve = 0;
  for (let round = 0; round <= items.length + 1; round++) {
    const { packed, omitted } = packNotesWithinBudget(items, Math.max(0, maxBytes - reserve));
    const footerItems = [...omitted.map(omissionText), ...missing.map((m) => `${m.id} (${m.reason})`)];
    const footer = footerItems.length > 0 ? `Omitted: ${footerItems.join("; ")}` : "";
    const body = packed.map((p) => p.content).join("\n\n");
    const output = body && footer ? `${body}\n\n${footer}` : body || footer || "no notes";
    if (utf8ByteLength(output) <= maxBytes || packed.length === 0) return output;
    reserve = utf8ByteLength(footer) + 2;
  }
  return "no notes";
}

export async function brainGet(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const args = GetArgs.parse(input);
  const ids = [...new Set(args.ids)];
  let mirror: MirrorNote[];
  try {
    const store = await ctx.store();
    const notes = new Map((await store.getNotes(ids)).map((n) => [n.id, n]));
    const [attachments, links] = await Promise.all([
      store.getAttachments([...notes.keys()]),
      store.listLinksForNotes([...notes.keys()]),
    ]);
    const items = ids.flatMap((id) => {
      const note = notes.get(id);
      if (!note) return [];
      const own = attachments.filter((a) => a.note_id === id);
      const connections = links.filter((l) => l.note_id === id);
      return [{ id, content: renderNoteForAgent(note, own, ctx.mirrorDir, connections) }];
    });
    const missing = ids.filter((id) => !notes.has(id)).map((id) => ({ id, reason: "not found" }));
    return text(packForAgent(items, missing, args.max_bytes));
  } catch (error) {
    mirror = await mirrorFallback(error, ctx.mirrorDir);
  }
  const byId = new Map(mirror.map((n) => [n.id, n]));
  const items = ids.flatMap((id) => {
    const note = byId.get(id);
    return note ? [{ id, content: renderMirrorNote(note) }] : [];
  });
  const missing = ids.filter((id) => !byId.has(id)).map((id) => ({ id, reason: "not in mirror" }));
  const budget = args.max_bytes - utf8ByteLength(`${OFFLINE_NOTE}\n`);
  return text(`${OFFLINE_NOTE}\n${packForAgent(items, missing, budget)}`);
}

// ---------------------------------------------------------------------------
// brain_save
// ---------------------------------------------------------------------------

const SaveArgs = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  summary: z.string().optional(),
  body_md: z.string().optional(),
  raw_text: z.string().optional(),
  type: NoteTypeSchema.optional(),
  status: z.enum(["draft", "active"]).optional(),
  project: z.string().min(1).optional(),
  tags: z.array(z.string().trim().min(1)).max(30).optional(),
  source: NoteSourceSchema.optional(),
  dedupe_key: z.string().min(1).max(500).optional(),
  replace_links: z.boolean().default(false),
  file_path: z.string().min(1).optional(),
  /** The (done) note this save comes from; gets an inbound `implements` link and its reuse_status. */
  derived_from: z.uuid().optional(),
  reuse: z.enum(["proven", "none"]).optional(),
});
type SaveArgs = z.infer<typeof SaveArgs>;

/** captures.raw_text CHECK in 0001_init.sql. */
const MAX_CAPTURE_BYTES = 100_000;

const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".html": "text/html",
  ".zip": "application/zip",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** Same layout as the apps: storage keys reject many characters, the real name stays in `filename`. */
export function attachmentStoragePath(userId: string, attachmentId: string, filename: string): string {
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  const base = slugify(dot > 0 ? filename.slice(0, dot) : filename);
  return `${userId}/${attachmentId}/${ext ? `${base}.${ext}` : base}`;
}

interface LocalFile {
  filename: string;
  bytes: Buffer;
  mime: string;
  sha256: string;
}

/** Credentials an injected prompt might ask an agent to "attach"; never uploaded. */
const SECRET_FILE = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|\.env(?:\..*)?|\.netrc|\.npmrc|\.pgpass|session\.json|\.?credentials(?:\.json)?|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx))$/i;
const SECRET_DIR = /(^|[\\/])\.(?:ssh|gnupg|aws|kube|docker|config[\\/]cortex)([\\/]|$)/;

/** `path.basename` without control characters, ≤ 200 chars; the real name shown to users. */
export function cleanFileName(name: string): string {
  const clean = basename(name).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return clean.slice(0, 200) || "file";
}

/**
 * Validated before any row is written, so a bad path never leaves an orphan capture or note. Only a
 * regular file (not a symlink, device, FIFO or directory) of 1 byte–25 MB that is not a credential.
 */
export async function readLocalFile(cwd: string, path: string): Promise<LocalFile> {
  if (path.includes("\0")) throw new UserError("file path contains a NUL byte");
  const absolute = resolve(cwd, path);
  const info = await lstat(absolute).catch(() => null);
  if (!info) throw new UserError(`file not found: ${absolute}`);
  if (info.isSymbolicLink()) throw new UserError(`refusing to attach a symlink: ${absolute}`);
  if (!info.isFile()) throw new UserError(`not a regular file: ${absolute}`);
  if (SECRET_FILE.test(basename(absolute)) || SECRET_DIR.test(absolute)) {
    throw new UserError(`refusing to attach a credential file, use brain_secret_save: ${absolute}`);
  }
  if (info.size === 0) throw new UserError(`file is empty: ${absolute}`);
  if (info.size > MAX_ATTACHMENT_BYTES) throw new UserError(`file exceeds 25 MB: ${absolute}`);
  const bytes = await readFile(absolute);
  // The file can change between lstat and read.
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new UserError(`file size changed while reading: ${absolute}`);
  }
  return {
    filename: cleanFileName(absolute),
    bytes,
    mime: MIME[extname(absolute).toLowerCase()] ?? "application/octet-stream",
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

async function attach(
  store: BrainStore,
  file: LocalFile,
  owner: { note_id: string } | { capture_id: string },
  uuid: () => string,
): Promise<string> {
  const id = uuid();
  const storagePath = attachmentStoragePath(store.userId, id, file.filename);
  await store.uploadFile(storagePath, file.bytes, file.mime);
  await store.insertAttachment({
    id,
    ...owner,
    storage_path: storagePath,
    filename: file.filename,
    mime: file.mime,
    bytes: file.bytes.byteLength,
    sha256: file.sha256,
  });
  return `attachment ${id} (${file.filename}) queued for processing`;
}

/** A caller mistake; reported to the agent as a tool error instead of a crash. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}

async function resolveSaveProject(store: BrainStore, ctx: Pick<ToolContext, "cwd">, project: string | undefined): Promise<string | null> {
  if (project === undefined) return ensureProjectRegistered(store, ctx.cwd);
  const match = (await store.listProjects()).find((p) => p.key === project || p.aliases.includes(project));
  if (match) return match.key;
  const repo = detectRepo(ctx.cwd);
  if (repo && repoKeys(repo).includes(project)) return ensureProjectRegistered(store, ctx.cwd);
  throw new UserError(`unknown project "${project}"`);
}

/** Key order-independent JSON, for "did anything change" checks. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

interface SavedNote {
  id: string;
  projectKey: string | null;
  message: string;
}

type NoteArgs = Pick<SaveArgs, "summary" | "body_md" | "type" | "status" | "project" | "tags" | "source" | "dedupe_key" | "reuse"> & {
  title: string;
};

async function saveNote(ctx: ToolContext, store: BrainStore, args: NoteArgs): Promise<SavedNote> {
  const body = args.body_md;
  if (body === undefined) throw new UserError("body_md is required with title");
  if (utf8ByteLength(body) > MAX_NOTE_BYTES) {
    throw new UserError(`body_md is ${utf8ByteLength(body)} bytes; max ${MAX_NOTE_BYTES}. Split it or link to the source.`);
  }
  const summary = (args.summary ?? "").trim();
  if (summary.length > MAX_SUMMARY_CHARS) throw new UserError(`summary is ${summary.length} chars; max ${MAX_SUMMARY_CHARS}`);

  const projectKey = await resolveSaveProject(store, ctx, args.project);
  // Tags left out of the call keep the stored ones; an explicit list, even an empty one, replaces them.
  const contentWith = (storedTags: string[]) => {
    const tags = args.tags ?? storedTags;
    return {
      project_key: projectKey,
      type: args.type ?? "note",
      title: args.title,
      summary,
      body_md: body,
      tags: args.reuse === "proven" ? [...new Set([...tags, "proven"])] : tags,
      source: args.source ?? {},
    };
  };
  // Proven artifacts are harvested from finished work: origin harvest puts them in Cortex Drafts review.
  const origin = args.dedupe_key?.startsWith("harvest:") || args.reuse === "proven" ? "harvest" : "agent";
  const where = projectKey ?? "unassigned";

  for (let attempt = 0; attempt < 4; attempt++) {
    if (args.dedupe_key) {
      const existing = await store.findNoteByDedupe(args.dedupe_key);
      if (existing) {
        const content = contentWith(existing.tags);
        const before = {
          project_key: existing.project_key,
          type: existing.type,
          title: existing.title,
          summary: existing.summary,
          body_md: existing.body_md,
          tags: existing.tags,
          source: existing.source,
        };
        const trashed = existing.deleted_at !== null;
        // Only an explicit status moves a saved note: an update must not pull an active one back to draft.
        const status = args.status ?? existing.status;
        const line = `${existing.id} · ${where} · ${existing.slug}`;
        if (!trashed && status === existing.status && stable(before) === stable(content)) {
          return { id: existing.id, projectKey, message: `unchanged ${line}` };
        }
        // Saving the same knowledge again brings a trashed note back instead of updating it out of sight.
        await store.updateNote(existing.id, { ...content, status, origin, ...(trashed ? { deleted_at: null } : {}) });
        return { id: existing.id, projectKey, message: `updated ${status} ${line}` };
      }
    }
    const status = args.status ?? "draft";
    const base = slugify(args.title);
    const taken = new Set(await store.slugsInProject(projectKey, base));
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    try {
      const row = await store.insertNote({
        ...contentWith([]),
        slug,
        status,
        origin,
        ...(args.dedupe_key ? { dedupe_key: args.dedupe_key } : {}),
      });
      return { id: row.id, projectKey, message: `saved ${status} ${row.id} · ${where} · ${row.slug}` };
    } catch (error) {
      // A concurrent writer took the slug or dedupe key: look again.
      if (!(error instanceof ConflictError)) throw error;
    }
  }
  throw new Error("could not save note: repeated unique conflicts");
}

/**
 * Mirrors the body's `[[slug]]`s into `relates` links and reports them, or null when there is nothing
 * to say. Only adds, unless `replace`: then it drops automatic links the body no longer has. A link
 * with a reason of its own, or of another kind, is never touched.
 */
async function syncWikilinks(store: BrainStore, note: SavedNote, body: string, replace: boolean): Promise<string | null> {
  const slugs = extractWikilinks(body);
  if (slugs.length === 0 && !replace) return null;
  const candidates = await store.listNoteSummaries({ slugs, includeDrafts: true });
  const { resolved, unresolved } = resolveWikilinkSlugs(slugs, candidates, note.projectKey, note.id);
  await store.upsertLinks(
    resolved.map((target) => ({
      from_id: note.id,
      to_id: target.id,
      kind: "relates" as const,
      created_by: "agent" as const,
      confirmed: true,
      reason: WIKILINK_REASON,
    })),
  );
  let removed = 0;
  if (replace) {
    const targets = new Set(resolved.map((target) => target.id));
    const dropped = (await store.listLinksForNotes([note.id])).filter(
      (l) =>
        l.direction === "out" &&
        l.kind === "relates" &&
        (!l.reason?.trim() || l.reason === WIKILINK_REASON) &&
        !targets.has(l.to_id) &&
        // Still in the body, just ambiguous now.
        !unresolved.includes(l.slug),
    );
    removed = await store.deleteLinks(dropped);
  }
  if (slugs.length === 0 && removed === 0) return null;
  return [
    `wikilinks: ${resolved.length} linked`,
    ...(removed > 0 ? [`${removed} removed`] : []),
    ...(unresolved.length > 0 ? [`not found or ambiguous: ${unresolved.map((slug) => `[[${slug}]]`).join(", ")}`] : []),
  ].join("; ");
}

async function requireNote(store: BrainStore, id: string): Promise<void> {
  if ((await store.getNotes([id])).length === 0) throw new UserError(`derived_from note ${id} not found`);
}

export async function brainSave(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const args = SaveArgs.parse(input);
  const uuid = ctx.uuid ?? randomUUID;
  // A title without raw_text saves a note; anything else is an inbox capture.
  const title = args.raw_text === undefined ? args.title : undefined;
  const isNote = title !== undefined;
  if (args.reuse === "none" && !args.derived_from) throw new UserError('reuse:"none" requires derived_from');
  if (args.reuse === "proven" && (!isNote || args.body_md === undefined)) {
    throw new UserError('reuse:"proven" requires title + body_md');
  }
  if (args.derived_from && args.reuse !== "none" && !isNote) throw new UserError("derived_from requires title + body_md");
  const file = args.file_path ? await readLocalFile(ctx.cwd, args.file_path) : null;
  const store = await ctx.store();
  const lines: string[] = [];

  if (args.reuse === "none" && args.derived_from) {
    await requireNote(store, args.derived_from);
    await store.updateNote(args.derived_from, { reuse_status: "none" });
    return text(`marked ${args.derived_from} reuse=none`);
  }

  if (title !== undefined) {
    if (args.derived_from) await requireNote(store, args.derived_from);
    const proven = args.reuse === "proven";
    const saved = await saveNote(ctx, store, {
      ...args,
      title,
      ...(proven ? { project: args.project ?? SHARED_PROJECT_KEY } : {}),
    });
    const { id } = saved;
    lines.push(saved.message);
    try {
      // Also for an unchanged note: a target it names may exist only now.
      const report = await syncWikilinks(store, saved, args.body_md ?? "", args.replace_links);
      if (report) lines.push(report);
    } catch (error) {
      // The note is saved: failing the call would tell the agent otherwise.
      lines.push(`warning: note saved, but wikilinks were not synced (${errorMessage(error)}); save again to retry`);
    }
    if (args.derived_from && args.derived_from !== id) {
      await store.upsertLinks([
        {
          from_id: id,
          to_id: args.derived_from,
          kind: "implements",
          created_by: "agent",
          confirmed: true,
          reason: "Reusable artifact from completed task",
        },
      ]);
      lines.push(`linked ${id} implements ${args.derived_from}`);
      if (proven) {
        await store.updateNote(args.derived_from, { reuse_status: "proven" });
        lines.push(`marked ${args.derived_from} reuse=proven`);
      }
    }
    if (file) lines.push(await attach(store, file, { note_id: id }, uuid));
  } else {
    const raw = (args.raw_text ?? args.body_md ?? args.summary ?? "").trim() || (file ? `Attached file: ${file.filename}` : "");
    if (!raw) throw new UserError("pass raw_text (capture) or title + body_md (note)");
    if (utf8ByteLength(raw) > MAX_CAPTURE_BYTES) throw new UserError(`raw_text exceeds ${MAX_CAPTURE_BYTES} bytes`);
    const captureId = await store.insertCapture(raw, uuid());
    lines.push(`capture ${captureId} queued for triage`);
    if (file) lines.push(await attach(store, file, { capture_id: captureId }, uuid));
  }
  return text(lines.join("\n"));
}

// ---------------------------------------------------------------------------
// brain_create_project
// ---------------------------------------------------------------------------

const ProjectKey = z.string().trim().min(1).max(300).regex(/^[^\s*]+$/, "must not contain spaces or *");

const CreateProjectArgs = z.object({
  key: ProjectKey,
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(MAX_SUMMARY_CHARS).optional(),
  stack: z.array(z.string().trim().min(1)).max(50).optional(),
  aliases: z.array(ProjectKey).max(50).optional(),
  create_card: z.boolean().default(false),
});

export async function brainCreateProject(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const { create_card: createCard, ...project } = CreateProjectArgs.parse(input);
  const store = await ctx.store();
  const projects = await store.listProjects();
  const own = projects.find((p) => p.key === project.key) ?? projects.find((p) => p.aliases.includes(project.key));
  for (const alias of project.aliases ?? []) {
    const taken = projects.find((p) => p !== own && (p.key === alias || p.aliases.includes(alias)));
    if (taken) throw new UserError(`alias "${alias}" already belongs to project ${taken.key}`);
  }
  const { key, created } = await store.createProject(project);
  const lines = [`${created ? "created" : "updated"} project ${key}`];
  if (createCard) {
    const cards = await store.listNoteSummaries({ projectKey: key, includeDrafts: true });
    const card = cards.find((n) => n.type === "project" && n.status !== "archived");
    const dedupeKey = `project-card:${key}`;
    const old = card ? null : await store.findNoteByDedupe(dedupeKey);
    if (card) {
      lines.push(`card exists: ${card.id} · ${card.status} · ${card.slug}`);
    } else if (old) {
      // Archived or trashed: bring it back as it was, saving over it would replace the user's text.
      await store.updateNote(old.id, { status: "active", deleted_at: null });
      lines.push(`card restored: ${old.id} · active · ${old.slug}`);
    } else {
      const facts = [
        project.summary,
        `Repository: \`${key}\``,
        project.stack?.length ? `Stack: ${project.stack.join(", ")}` : undefined,
      ];
      const saved = await saveNote(ctx, store, {
        title: project.title,
        summary: project.summary,
        body_md: facts.filter(Boolean).join("\n\n"),
        type: "project",
        status: "active",
        project: key,
        dedupe_key: dedupeKey,
      });
      lines.push(`card: ${saved.message}`);
    }
  }
  return text(lines.join("\n"));
}

// ---------------------------------------------------------------------------
// brain_update_status
// ---------------------------------------------------------------------------

const UpdateStatusArgs = z.object({
  ids: z.array(z.uuid()).min(1).max(100),
  status: z.enum(["draft", "active", "done", "archived"]) satisfies z.ZodType<NoteStatus>,
});

export async function brainUpdateStatus(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const args = UpdateStatusArgs.parse(input);
  const ids = [...new Set(args.ids)];
  const updated = new Set(await (await ctx.store()).updateNotesStatus(ids, args.status));
  const missing = ids.filter((id) => !updated.has(id));
  if (updated.size === 0) throw new UserError(`not found: ${missing.join(", ")}`);
  return text(
    [`${updated.size} note(s) now ${args.status}`, ...(missing.length > 0 ? [`not found: ${missing.join(", ")}`] : [])].join("\n"),
  );
}

// ---------------------------------------------------------------------------
// brain_link / brain_unlink
// ---------------------------------------------------------------------------

/** Accepts `{ links: [...] }`, one link in the top-level fields, or both. */
function linkItems(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input;
  const { links, ...single } = input as { links?: unknown };
  if (links === undefined) return [single];
  return Array.isArray(links) && Object.keys(single).length > 0 ? [...(links as unknown[]), single] : links;
}

const LinkTarget = z
  .object({ from_id: z.uuid(), to_id: z.uuid() })
  .refine((link) => link.from_id !== link.to_id, "a note cannot link to itself");
const LinkArgs = z.preprocess(
  linkItems,
  z
    .array(
      LinkTarget.and(
        z.object({
          kind: LinkKindSchema,
          reason: z.string().trim().max(500).optional(),
          confirmed: z.boolean().optional(),
        }),
      ),
    )
    .min(1)
    .max(50),
);
const UnlinkArgs = z.preprocess(
  linkItems,
  z.array(LinkTarget.and(z.object({ kind: LinkKindSchema.optional() }))).min(1).max(50),
);

export async function brainLink(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const links = LinkArgs.parse(input);
  const store = await ctx.store();
  const ids = [...new Set(links.flatMap((l) => [l.from_id, l.to_id]))];
  const slugs = new Map((await store.listNoteSummaries({ ids, includeDrafts: true })).map((n) => [n.id, n.slug]));
  const missing = ids.filter((id) => !slugs.has(id));
  if (missing.length > 0) throw new UserError(`notes not found, nothing linked: ${missing.join(", ")}`);
  const changed = await store.upsertLinks(
    links.map(({ from_id, to_id, kind, reason, confirmed }) => ({
      from_id,
      to_id,
      kind,
      created_by: "agent" as const,
      ...(reason ? { reason } : {}),
      ...(confirmed === undefined ? {} : { confirmed }),
    })),
    { overwriteReason: true },
  );
  return text(
    [
      `${links.length} link(s) in place, ${changed} new or changed`,
      ...links.map((l) => `${slugs.get(l.from_id)} -> [${l.kind}] -> ${slugs.get(l.to_id)}`),
    ].join("\n"),
  );
}

export async function brainUnlink(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const removed = await (await ctx.store()).deleteLinks(UnlinkArgs.parse(input));
  return text(removed === 0 ? "no matching links" : `removed ${removed} link(s)`);
}

// ---------------------------------------------------------------------------
// brain_get_graph
// ---------------------------------------------------------------------------

const GraphArgs = z.object({
  project: z.string().min(1).optional(),
  include_links: z.boolean().default(true),
  hubs_only: z.boolean().default(false),
  limit: z.number().int().min(1).max(500).default(50),
});

/** A note without a project card is a hub from this many links on. */
const MIN_HUB_LINKS = 3;

export async function brainGetGraph(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const args = GraphArgs.parse(input);
  const store = await ctx.store();
  const all = await store.listProjects();
  const wanted = args.project === "*" ? undefined : args.project;
  const projects = wanted === undefined ? all : all.filter((p) => p.key === wanted || p.aliases.includes(wanted)).slice(0, 1);
  const projectKey = wanted === undefined ? undefined : projects[0]?.key;
  if (wanted !== undefined && projectKey === undefined) throw new UserError(`unknown project "${wanted}"`);
  const scope = projectKey === undefined ? {} : { projectKey };
  const [summaries, links] = await Promise.all([
    store.listNoteSummaries({ ...scope, includeDrafts: true }),
    store.listAllLinks(scope),
  ]);
  const notes = summaries.filter((n) => n.status !== "archived");

  const degree = new Map<string, number>();
  for (const id of links.flatMap((l) => [l.from_id, l.to_id])) degree.set(id, (degree.get(id) ?? 0) + 1);
  const linksOf = (n: NoteGraphItem) => degree.get(n.id) ?? 0;
  const hubs = notes
    .filter((n) => n.type === "project" || linksOf(n) >= MIN_HUB_LINKS)
    .sort((a, b) => Number(b.type === "project") - Number(a.type === "project") || linksOf(b) - linksOf(a) || a.slug.localeCompare(b.slug));
  const hubIds = new Set(hubs.map((n) => n.id));

  const capped = (title: string, lines: string[]) => [
    `${title} (${lines.length}):`,
    ...lines.slice(0, args.limit),
    ...(lines.length > args.limit ? [`… ${lines.length - args.limit} more, raise limit`] : []),
  ];
  const projectLines = [...projects]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((p) => {
      const card = hubs.find((n) => n.type === "project" && n.project_key === p.key);
      const aliases = p.aliases.filter((alias) => alias !== p.key);
      return [
        p.key,
        ...(p.title && p.title !== p.key ? [p.title] : []),
        ...(aliases.length > 0 ? [`aliases: ${aliases.join(", ")}`] : []),
        `${notes.filter((n) => n.project_key === p.key).length} notes`,
        `card: ${card?.id ?? "none"}`,
      ].join(" · ");
    });
  const hubLines = hubs.map(
    (n) => `${n.id} · ${n.type}${n.status === "active" ? "" : ` (${n.status})`} · ${n.project_key ?? "unassigned"} · ${n.slug} — ${n.title} (${linksOf(n)} links)`,
  );
  const linkLines = links
    .filter((l) => !args.hubs_only || (hubIds.has(l.from_id) && hubIds.has(l.to_id)))
    .map((l) => `${l.from_slug} -> [${l.kind}] -> ${l.to_slug}${l.reason && l.reason !== WIKILINK_REASON ? ` (${l.reason.replace(/\s+/g, " ").trim()})` : ""}`);
  // Projects are never capped: an agent that misses one here would create it again.
  return text(
    [
      `Projects (${projectLines.length}):`,
      ...projectLines,
      "",
      ...capped("Hubs", hubLines),
      ...(args.include_links ? ["", ...capped("Links", linkLines)] : []),
    ].join("\n"),
  );
}

// ---------------------------------------------------------------------------
// brain_secret_*: no tool returns a value, changes agent access or deletes a secret
// ---------------------------------------------------------------------------

const SecretListArgs = z.object({ project: z.string().min(1).optional() });
// Strict, so that a `value` argument is refused by name instead of being ignored.
const SecretSaveArgs = z.strictObject({
  name: z.string(),
  file_path: z.string().min(1),
  kind: SecretKindSchema.optional(),
  description: z.string().trim().optional(),
  project: z.string().min(1).optional(),
});
const SecretWriteArgs = z.object({ name: z.string(), path: z.string().min(1), overwrite: z.boolean().default(false) });

async function secretContext(ctx: ToolContext): Promise<SecretContext & { store: BrainStore }> {
  const store = await ctx.store();
  const keys = ctx.vaultKeys?.(store.userId) ?? createVaultKeyStore(configDir(), store.userId);
  return { store, keys, interactive: false, client: clientLabel("mcp") };
}

/** The named project; for a new secret without one, the repo of the working directory. */
export const secretProject =
  (store: BrainStore, ctx: Pick<ToolContext, "cwd">, project: string | undefined) => async (exists: boolean) =>
    exists && project === undefined ? undefined : resolveSaveProject(store, ctx, project);

export async function brainSecretList(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const { project } = SecretListArgs.parse(input);
  const secrets = await (await ctx.store()).listSecrets(project);
  return text(secrets.length === 0 ? "no secrets" : secrets.map(formatSecret).join("\n"));
}

export async function brainSecretSave(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const args = SecretSaveArgs.parse(input);
  const file = await readSecretFile(ctx.cwd, args.file_path, ctx.cwd);
  const secrets = await secretContext(ctx);
  const kind = args.kind ?? file.kind;
  const saved = await saveSecret(secrets, {
    name: args.name,
    kind,
    data: kind === "value" ? trimFinalNewline(file.data) : file.data,
    description: args.description,
    projectKey: secretProject(secrets.store, ctx, args.project),
    filename: file.filename,
  });
  return text(
    [
      savedLine(args.name, saved),
      `The plaintext file still exists: ${file.path}. Keep it out of git, or ask the user whether to delete it.`,
    ].join("\n"),
  );
}

export async function brainSecretWrite(ctx: ToolContext, input: unknown): Promise<ToolResult> {
  const { name, ...target } = SecretWriteArgs.parse(input);
  const { path, meta } = await writeSecret(await secretContext(ctx), name, { cwd: ctx.cwd, ...target });
  return text(writtenLine(path, meta));
}

// ---------------------------------------------------------------------------

const HANDLERS: Record<ToolName, (ctx: ToolContext, input: unknown) => Promise<ToolResult>> = {
  brain_search: brainSearch,
  brain_get: brainGet,
  brain_save: brainSave,
  brain_create_project: brainCreateProject,
  brain_update_status: brainUpdateStatus,
  brain_link: brainLink,
  brain_unlink: brainUnlink,
  brain_get_graph: brainGetGraph,
  brain_secret_list: brainSecretList,
  brain_secret_save: brainSecretSave,
  brain_secret_write: brainSecretWrite,
};

/** Never throws: bad input, offline saves and auth problems come back as tool errors. */
export async function callTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolResult> {
  const handler = HANDLERS[name as ToolName] as ((ctx: ToolContext, input: unknown) => Promise<ToolResult>) | undefined;
  // Errors are redacted; successful output is not, or notes with `Bearer …` snippets would come back damaged.
  const failure = (message: string) => text(redactSecrets(message), true);
  if (!handler) return failure(`unknown tool: ${name}`);
  try {
    return await handler(ctx, input ?? {});
  } catch (error) {
    if (error instanceof z.ZodError) {
      return failure(`invalid arguments: ${error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
    }
    if (error instanceof OfflineError) return failure(`offline: ${error.message}; nothing was saved, retry later`);
    return failure(errorMessage(error));
  }
}
