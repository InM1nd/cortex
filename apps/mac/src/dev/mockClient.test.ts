import { clearProviderKey, fetchProviderKeys, saveProviderKey } from "@cortex/core";
import { describe, expect, it } from "vitest";
import { saveNoteVersioned } from "../lib/noteSave.ts";
import {
  addProject,
  countHarvestDrafts,
  createNote,
  deleteLink,
  deleteNotesForever,
  fetchHarvestDrafts,
  fetchNoteDetail,
  fetchNoteIndex,
  fetchOpenCaptures,
  fetchSettings,
  listLinks,
  listTrash,
  loadPromotionTargets,
  noteWriteApi,
  searchNoteIds,
  setNoteTrashed,
  updateSettings,
} from "../lib/notes.ts";
import { memoryStore } from "../lib/storage.ts";
import { createMockClient } from "./mockClient.ts";

// The real query functions run against the mock, so a new query shape it can't serve fails here.
describe("dev mock client", () => {
  it("serves every workspace query", async () => {
    const client = createMockClient();
    const index = await fetchNoteIndex(client, memoryStore());
    expect(index.length).toBeGreaterThan(15);
    // `origin_repo:source->>repo_key`: a Shared note knows the project it was harvested from.
    expect(index.find((n) => n.slug === "exponential-backoff-with-jitter")).toMatchObject({ project_key: "_shared", origin_repo: "github.com/inm1nd/jobber" });
    // Six harvest drafts plus one proven artifact from a done task.
    expect(await countHarvestDrafts(client)).toBe(7);
    expect((await fetchHarvestDrafts(client)).length).toBe(7);
    expect((await fetchOpenCaptures(client)).map((c) => c.status)).toContain("proposed");
    expect((await listLinks(client)).length).toBeGreaterThan(10);
    expect(await fetchSettings(client)).toMatchObject({ triage_effort: "medium" });
    expect(await loadPromotionTargets(client, "inm1nd/cortex")).toMatchObject({ kind: "ok" });

    const detail = await fetchNoteDetail(client, index.find((n) => n.slug === "triage-prompt-budget")!.id);
    expect(detail.attachments.length).toBe(3);
    expect(detail.links.length).toBeGreaterThan(0);

    expect((await searchNoteIds(client, { query: "outbox", project: null, type: null, includeArchived: false })).length).toBeGreaterThan(0);
  });

  it("reads link reasons and removes one link, from either end", async () => {
    const client = createMockClient();
    const links = await listLinks(client);
    const link = links.find((l) => l.reason === "Same offline-first reasoning")!;
    expect(link).toMatchObject({ kind: "derived_from", created_by: "llm", confirmed: true });
    const incoming = (await fetchNoteDetail(client, link.to_id)).links.find((l) => l.id === link.from_id);
    expect(incoming).toMatchObject({ direction: "in", reason: "Same offline-first reasoning" });
    await deleteLink(client, link.from_id, link.to_id, link.kind);
    expect((await listLinks(client)).length).toBe(links.length - 1);
    expect((await fetchNoteDetail(client, link.to_id)).links.some((l) => l.id === link.from_id)).toBe(false);
  });

  it("trashes, restores and deletes notes forever", async () => {
    const client = createMockClient();
    const store = memoryStore();
    const seeded = await listTrash(client);
    expect(seeded.map((n) => n.title)).toEqual(["Read: Local-first software"]);
    expect((await fetchNoteIndex(client, store)).some((n) => n.id === seeded[0]!.id)).toBe(false);

    const note = await createNote(client, { title: "Doomed", type: "note", project_key: null });
    await setNoteTrashed(client, note.id, true);
    expect((await fetchNoteIndex(client, store)).some((n) => n.id === note.id)).toBe(false);
    expect((await searchNoteIds(client, { query: "doomed", project: null, type: null, includeArchived: true })).length).toBe(0);
    // Trashing is not an edit: an editor open at the old version can still save.
    expect(await saveNoteVersioned(noteWriteApi(client), note, { title: "Doomed still" })).toMatchObject({ kind: "saved" });

    await setNoteTrashed(client, note.id, false);
    expect((await fetchNoteIndex(client, store)).some((n) => n.id === note.id)).toBe(true);
    // Delete forever skips live notes.
    expect(await deleteNotesForever(client, [note.id, ...seeded.map((n) => n.id)])).toBe(1);
    expect(await listTrash(client)).toEqual([]);
  });

  it("saves the multiple speakers setting", async () => {
    const client = createMockClient();
    const row = (await fetchSettings(client))!;
    expect(row.multi_speaker).toBe(false);
    await updateSettings(client, row.owner_id, { multi_speaker: true });
    expect((await fetchSettings(client))!.multi_speaker).toBe(true);
  });

  it("saves and clears provider API keys, keeping only the hint", async () => {
    const client = createMockClient();
    expect((await fetchProviderKeys(client)).gemini.source).toBe("server");
    const saved = await saveProviderKey(client, "gemini", "demo-provider-key-wxyz");
    expect(saved.gemini).toMatchObject({ source: "user", hint: "wxyz" });
    expect(JSON.stringify(await fetchProviderKeys(client))).not.toContain("demo-provider");
    expect((await clearProviderKey(client, "gemini")).gemini.source).toBe("server");
    expect((await clearProviderKey(client, "anthropic")).anthropic.source).toBe("none");
  });

  it("adds a project once: a taken key returns the existing project with its title", async () => {
    const client = createMockClient();
    const created = await addProject(client, " murr ", "Мурр");
    expect(created).toMatchObject({ key: "murr", title: "Мурр" });
    expect(await addProject(client, "murr", "Other title")).toEqual(created);
  });

  it("creates notes and detects version conflicts", async () => {
    const client = createMockClient();
    const note = await createNote(client, { title: "Untitled note", type: "note", project_key: null });
    const again = await createNote(client, { title: "Untitled note", type: "note", project_key: "inm1nd/cortex" });
    expect(again.slug).toBe(note.slug); // different project, same slug is fine
    const saved = await saveNoteVersioned(noteWriteApi(client), note, { title: "Renamed" });
    expect(saved).toMatchObject({ kind: "saved" });
    expect(await saveNoteVersioned(noteWriteApi(client), note, { title: "Stale write" })).toMatchObject({ kind: "conflict" });
  });
});
