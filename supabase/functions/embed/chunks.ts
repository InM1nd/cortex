import { z } from "npm:zod@4.6.7";
import { toPgVector } from "../_shared/store.ts";
import type { SupabaseClient } from "../_shared/supabase.ts";

export const CHUNK_CHARS = 1800;
export const CHUNK_OVERLAP = 200;

export interface ChunkStore {
  /** Makes the stored chunks equal to `chunks`; unchanged ones keep their embedding. */
  sync(attachmentId: string, chunks: string[]): Promise<void>;
  /** Chunks without an embedding, in order. */
  pending(attachmentId: string, limit: number): Promise<Array<{ id: string; content: string }>>;
  setEmbedding(chunkId: string, embedding: number[]): Promise<void>;
}

/** Moves an index off the middle of a surrogate pair: Postgres rejects a lone half. */
function charBoundary(text: string, index: number): number {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
}

/**
 * Overlapping pieces of up to CHUNK_CHARS. A piece ends at the last paragraph, line, sentence or word break
 * in its second half, and the next one starts at a word up to CHUNK_OVERLAP characters earlier.
 */
export function chunkText(source: string): string[] {
  const text = source.trim();
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + CHUNK_CHARS, text.length);
    if (end < text.length) {
      const half = text.slice(start + CHUNK_CHARS / 2, end);
      const separator = ["\n\n", "\n", ". ", " "].find((candidate) => half.includes(candidate));
      end = separator
        ? start + CHUNK_CHARS / 2 + half.lastIndexOf(separator) + separator.length
        : charBoundary(text, end);
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end === text.length) break;
    const overlap = charBoundary(text, end - CHUNK_OVERLAP);
    const space = text.slice(overlap, end - 1).search(/\s/);
    start = space < 0 ? overlap : overlap + space;
  }
  return chunks;
}

/** Over the service-role client, which bypasses RLS: callers pass ids of attachments they loaded. */
export function createChunkStore(db: SupabaseClient): ChunkStore {
  return {
    async sync(attachmentId, chunks) {
      const { error } = await db.rpc("cortex_sync_attachment_chunks", {
        p_attachment_id: attachmentId,
        p_chunks: chunks,
      });
      if (error) throw new Error(`sync attachment chunks: ${error.message}`);
    },

    async pending(attachmentId, limit) {
      const { data, error } = await db.from("attachment_chunks").select("id, content")
        .eq("attachment_id", attachmentId).is("embedding", null).order("chunk_index").limit(limit);
      if (error) throw new Error(`load attachment chunks: ${error.message}`);
      return z.array(z.object({ id: z.string(), content: z.string() })).parse(data);
    },

    async setEmbedding(chunkId, embedding) {
      const { error } = await db.from("attachment_chunks").update({ embedding: toPgVector(embedding) })
        .eq("id", chunkId);
      if (error) throw new Error(`store chunk embedding: ${error.message}`);
    },
  };
}
