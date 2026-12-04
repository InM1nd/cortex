import { z } from "npm:zod@4.6.7";
import { formatSearchLine, packNotesWithinBudget } from "../_shared/budget.ts";
import type { Embedder } from "../_shared/llm/types.ts";
import { MAX_INDEX_BYTES, NoteStatusSchema, NoteTypeSchema } from "../_shared/schemas.ts";
import type { NoteContent } from "../_shared/schemas.ts";
import type { NoteReader } from "../_shared/store.ts";
import {
  bearerToken,
  CORS_HEADERS,
  errorMessage,
  json,
  PAYLOAD_TOO_LARGE,
  payloadTooLarge,
  readJson,
} from "../_shared/supabase.ts";

export const MAX_GET_BYTES = 100_000;

export const SearchRequestSchema = z.object({
  mode: z.enum(["search", "get"]).default("search"),
  query: z.string().max(2000).default(""),
  project_key: z.string().min(1).nullable().optional(),
  include_shared: z.boolean().optional(),
  types: z.array(NoteTypeSchema).optional(),
  statuses: z.array(NoteStatusSchema).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  ids: z.array(z.uuid()).max(100).optional(),
  max_bytes: z.number().int().min(1).max(MAX_GET_BYTES).optional(),
});
export type SearchRequest = z.infer<typeof SearchRequestSchema>;

export interface AuthenticatedCaller {
  userId: string;
  /** Reads through the caller's JWT, so RLS applies. */
  notes: NoteReader;
}

export interface SearchDeps {
  authenticate(jwt: string): Promise<AuthenticatedCaller | null>;
  embedder: Embedder | null;
  embedModel?: string;
}

/** Whole-note content for agents; packing never cuts a note in half. */
export function renderNote(note: NoteContent): string {
  return `## ${note.title}\n${formatSearchLine(note)}\n\n${note.body_md}`;
}

async function queryEmbedding(deps: SearchDeps, query: string): Promise<number[] | null> {
  if (!deps.embedder || !query.trim()) return null;
  try {
    return await deps.embedder.embedText(query, {
      taskType: "RETRIEVAL_QUERY",
      ...(deps.embedModel ? { model: deps.embedModel } : {}),
    });
  } catch (error) {
    console.warn("query embedding failed, falling back to full text + trigram:", errorMessage(error));
    return null;
  }
}

export function createSearchHandler(deps: SearchDeps): (req: Request) => Promise<Response> {
  const reply = (body: unknown, status = 200) => json(body, status, CORS_HEADERS);

  return async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (req.method !== "POST") return reply({ error: "method not allowed" }, 405);

    const jwt = bearerToken(req);
    const caller = jwt ? await deps.authenticate(jwt) : null;
    if (!caller) return reply({ error: "unauthorized" }, 401);

    const raw = await readJson(req);
    if (raw === PAYLOAD_TOO_LARGE) return payloadTooLarge(CORS_HEADERS);
    const parsed = SearchRequestSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return reply(
        { error: "invalid request", issues: parsed.error.issues.map((issue) => issue.message) },
        400,
      );
    }
    const request = parsed.data;

    try {
      const runSearch = async () => {
        const embedding = await queryEmbedding(deps, request.query);
        const results = await caller.notes.searchNotes(caller.userId, {
          query: request.query,
          embedding,
          projectKey: request.project_key ?? null,
          ...(request.include_shared === undefined ? {} : { includeShared: request.include_shared }),
          types: request.types ?? null,
          ...(request.statuses === undefined ? {} : { statuses: request.statuses }),
          limit: request.limit ?? 20,
        });
        return { results, embeddingUsed: embedding !== null };
      };

      if (request.mode === "search") {
        const { results, embeddingUsed } = await runSearch();
        return reply({
          mode: "search",
          embedding_used: embeddingUsed,
          results: results.map((row) => ({ ...row, line: formatSearchLine(row) })),
        });
      }

      const ids = request.ids ?? (await runSearch()).results.map((row) => row.id);
      const notes = await caller.notes.getNotes(caller.userId, ids);
      const maxBytes = request.max_bytes ?? MAX_INDEX_BYTES;
      const { packed, omitted, totalBytes } = packNotesWithinBudget(
        notes.map((note) => ({ id: note.id, content: renderNote(note), note })),
        maxBytes,
      );
      return reply({
        mode: "get",
        max_bytes: maxBytes,
        total_bytes: totalBytes,
        notes: packed.map(({ note, content }) => ({
          id: note.id,
          project_key: note.project_key,
          slug: note.slug,
          type: note.type,
          title: note.title,
          summary: note.summary,
          tags: note.tags,
          stale: note.stale,
          version: note.version,
          token_estimate: note.token_estimate,
          content,
        })),
        omitted,
      });
    } catch (error) {
      console.error("search failed:", errorMessage(error));
      return reply({ error: "search failed" }, 500);
    }
  };
}
