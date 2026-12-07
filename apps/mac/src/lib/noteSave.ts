import {
  MAX_NOTE_BYTES,
  MAX_SUMMARY_CHARS,
  utf8ByteLength,
  type TablesUpdate,
} from "@cortex/core";

/** Editable fields of a note; `version` is the one the editor loaded. */
export type NotePatch = Pick<TablesUpdate<"notes">, "title" | "summary" | "body_md" | "type" | "project_key" | "tags" | "status">;

export interface VersionedNote {
  id: string;
  version: number;
}

export interface NoteWriteApi<T extends VersionedNote> {
  /** UPDATE … WHERE id = $id AND version = $version; null when no row matched. */
  updateIfVersion(id: string, version: number, patch: NotePatch): Promise<T | null>;
  fetchNote(id: string): Promise<T | null>;
}

export type SaveResult<T> =
  | { kind: "saved"; note: T }
  /** Someone else saved first; `latest` is their version (null if the note is gone). */
  | { kind: "conflict"; latest: T | null }
  | { kind: "invalid"; problems: string[] };

export function validateNotePatch(patch: NotePatch): string[] {
  const problems: string[] = [];
  if (patch.title !== undefined && (patch.title.trim().length === 0 || patch.title.length > 200)) {
    problems.push("Title is required (max 200 characters)");
  }
  if (patch.summary !== undefined && Array.from(patch.summary).length > MAX_SUMMARY_CHARS) {
    problems.push(`Summary is longer than ${MAX_SUMMARY_CHARS} characters`);
  }
  if (patch.body_md !== undefined && utf8ByteLength(patch.body_md) > MAX_NOTE_BYTES) {
    problems.push(`Body is larger than ${MAX_NOTE_BYTES} B`);
  }
  return problems;
}

/** Optimistic concurrency: the DB trigger bumps `version` on every content change. */
export async function saveNoteVersioned<T extends VersionedNote>(
  api: NoteWriteApi<T>,
  note: VersionedNote,
  patch: NotePatch,
): Promise<SaveResult<T>> {
  const problems = validateNotePatch(patch);
  if (problems.length > 0) return { kind: "invalid", problems };
  const saved = await api.updateIfVersion(note.id, note.version, patch);
  if (saved) return { kind: "saved", note: saved };
  return { kind: "conflict", latest: await api.fetchNote(note.id) };
}
