import { describe, expect, it } from "vitest";
import { MAX_NOTE_BYTES } from "@cortex/core";
import { saveNoteVersioned, validateNotePatch, type NotePatch, type NoteWriteApi } from "./noteSave.ts";

interface Row {
  id: string;
  version: number;
  title: string;
  body_md: string;
}

/** Mimics the DB: UPDATE … WHERE version = $expected, trigger bumps version on change. */
class FakeNotes implements NoteWriteApi<Row> {
  rows = new Map<string, Row>([["n1", { id: "n1", version: 3, title: "Old", body_md: "body" }]]);
  updates = 0;
  async updateIfVersion(id: string, version: number, patch: NotePatch) {
    const row = this.rows.get(id);
    if (!row || row.version !== version) return null;
    this.updates += 1;
    const next = { ...row, ...(patch.title !== undefined ? { title: patch.title } : {}), ...(patch.body_md !== undefined ? { body_md: patch.body_md } : {}), version: row.version + 1 };
    this.rows.set(id, next);
    return next;
  }
  async fetchNote(id: string) {
    return this.rows.get(id) ?? null;
  }
}

describe("saveNoteVersioned", () => {
  it("saves when the version matches and returns the bumped row", async () => {
    const api = new FakeNotes();
    const result = await saveNoteVersioned(api, { id: "n1", version: 3 }, { title: "New" });
    expect(result).toEqual({ kind: "saved", note: { id: "n1", version: 4, title: "New", body_md: "body" } });
  });

  it("reports a conflict with the latest row when someone saved first", async () => {
    const api = new FakeNotes();
    await saveNoteVersioned(api, { id: "n1", version: 3 }, { title: "From Android" });
    const result = await saveNoteVersioned(api, { id: "n1", version: 3 }, { title: "From Mac" });
    expect(result).toEqual({ kind: "conflict", latest: { id: "n1", version: 4, title: "From Android", body_md: "body" } });
    expect(api.rows.get("n1")?.title).toBe("From Android");
  });

  it("overwrites after a conflict by retrying with the latest version", async () => {
    const api = new FakeNotes();
    await saveNoteVersioned(api, { id: "n1", version: 3 }, { title: "Theirs" });
    const conflict = await saveNoteVersioned(api, { id: "n1", version: 3 }, { title: "Mine" });
    if (conflict.kind !== "conflict" || !conflict.latest) throw new Error("expected conflict");
    const retry = await saveNoteVersioned(api, conflict.latest, { title: "Mine" });
    expect(retry).toMatchObject({ kind: "saved", note: { title: "Mine", version: 5 } });
  });

  it("reports a deleted note as a conflict with no latest row", async () => {
    const api = new FakeNotes();
    api.rows.clear();
    expect(await saveNoteVersioned(api, { id: "n1", version: 3 }, { title: "x" })).toEqual({ kind: "conflict", latest: null });
  });

  it("validates limits before touching the database", async () => {
    const api = new FakeNotes();
    const result = await saveNoteVersioned(api, { id: "n1", version: 3 }, { body_md: "я".repeat(MAX_NOTE_BYTES / 2 + 1), title: " " });
    expect(result.kind).toBe("invalid");
    expect(api.updates).toBe(0);
    expect(validateNotePatch({ summary: "a".repeat(161) })).toEqual(["Summary is longer than 160 characters"]);
    expect(validateNotePatch({ body_md: "я".repeat(MAX_NOTE_BYTES / 2) })).toEqual([]);
  });
});
