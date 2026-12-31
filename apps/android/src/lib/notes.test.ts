import { describe, expect, it } from "vitest";
import { createMockClient, MockBackend } from "../dev/mockClient";
import { cardStatusLabel, noteStatusLabel, reuseOutcomeLabel } from "../labels";
import {
  addProject,
  aggregateProjectStats,
  createNote,
  deleteNotesForever,
  FEED_LIMIT,
  fetchFeed,
  fetchNoteDetail,
  fetchPages,
  fetchTrash,
  filterStatuses,
  isOnBoard,
  matchesLifecycle,
  setNoteTrashed,
  updateNote,
  type FeedNote,
} from "./notes";

const note = (
  project_key: string | null,
  status: NonNullable<FeedNote["promotion"]>["status"] | null = null,
  stale = false,
): Pick<FeedNote, "project_key" | "stale" | "promotion"> => ({
  project_key,
  stale,
  promotion: status ? { status, card_status: null } : null,
});

describe("project stats", () => {
  it("counts notes, board cards and stale notes per project, with null for no project", () => {
    const stats = aggregateProjectStats([
      note("a", "created"),
      note("a", "pending", true),
      note("a", "failed"),
      note("a"),
      note("b", "claimed"),
      note(null),
    ]);
    expect(stats.get("a")).toEqual({ noteCount: 4, boardCount: 2, staleCount: 1 });
    expect(stats.get("b")).toEqual({ noteCount: 1, boardCount: 1, staleCount: 0 });
    expect(stats.get(null)).toEqual({ noteCount: 1, boardCount: 0, staleCount: 0 });
    expect(stats.has("c")).toBe(false);
  });

  it("treats only live promotions as on board (the Notes filter rule)", () => {
    const notes = [note("a", "created"), note("a", "failed"), note("a"), note("b", "pending")];
    expect(notes.filter(isOnBoard).map((n) => n.promotion?.status)).toEqual(["created", "pending"]);
  });
});

describe("fetchFeed", () => {
  const filter = { query: "", type: null, includeArchived: false } as const;

  it("adds the Shared notes harvested from the selected project's repo after its own notes", async () => {
    const client = createMockClient(new MockBackend());
    const rows = await fetchFeed(client, { ...filter, project: "github.com/inm1nd/jobber" });
    const shared = rows.filter((n) => n.project_key === "_shared");
    expect(rows[0]?.project_key).toBe("github.com/inm1nd/jobber");
    expect(shared.map((n) => n.title)).toEqual(["Exponential backoff with jitter"]);
    expect(shared[0]?.origin_repo).toBe("github.com/inm1nd/jobber");
  });

  it("keeps Shared and All views to their own rows", async () => {
    const client = createMockClient(new MockBackend());
    const shared = await fetchFeed(client, { ...filter, project: "_shared" });
    expect(shared.every((n) => n.project_key === "_shared")).toBe(true);
    const all = await fetchFeed(client, { ...filter, project: null });
    expect(new Set(all.map((n) => n.id)).size).toBe(all.length);
  });
});

describe("done lifecycle", () => {
  const filter = { query: "", project: null, type: null, includeArchived: false } as const;
  const titles = (rows: FeedNote[]) => rows.map((n) => n.title).sort();

  it("keeps done notes out of the live feed and shows them under the lenses", async () => {
    const client = createMockClient(new MockBackend());
    const live = await fetchFeed(client, filter);
    expect(live.some((n) => n.status === "done")).toBe(false);
    expect(live.map((n) => n.title)).toContain("Retry wrapper for PostgREST");
    expect(titles(await fetchFeed(client, { ...filter, lifecycle: "done" }))).toEqual([
      "Fix share sheet title on Android 15",
      "Retry wrapper for Supabase calls",
    ]);
    expect(titles(await fetchFeed(client, { ...filter, lifecycle: "review" }))).toEqual(["Fix share sheet title on Android 15"]);
    expect(titles(await fetchFeed(client, { ...filter, lifecycle: "proven" }))).toEqual([
      "Retry wrapper for PostgREST",
      "Retry wrapper for Supabase calls",
    ]);
  });

  it("asks the server for done notes only under a lens", () => {
    expect(filterStatuses(filter)).toEqual(["inbox", "proposed", "draft", "active"]);
    expect(filterStatuses({ ...filter, lifecycle: "review", includeArchived: true })).toEqual(["done"]);
    expect(filterStatuses({ ...filter, lifecycle: "proven", includeArchived: true })).toEqual(["inbox", "proposed", "draft", "active", "done", "archived"]);
    // Cards cached by older builds have no reuse_status.
    expect(matchesLifecycle({ status: "done", tags: [] }, "review")).toBe(false);
    expect(matchesLifecycle({ status: "active", tags: ["proven"] }, "proven")).toBe(true);
  });

  it("loads environments and inbound implements links with the note", async () => {
    const client = createMockClient(new MockBackend());
    const done = (await fetchFeed(client, { ...filter, lifecycle: "done" })).find((n) => n.reuse_status === "proven");
    const detail = await fetchNoteDetail(client, done?.id ?? "");
    expect(detail.note.reuse_status).toBe("proven");
    expect(detail.links).toContainEqual(expect.objectContaining({ kind: "implements", direction: "in", title: "Retry wrapper for PostgREST" }));
    expect(detail.environments?.map((e) => e.environment_key).sort()).toEqual(["studio-mbp", "wsl-desktop"]);
  });

  it("labels done, reuse outcomes and board columns", () => {
    expect(noteStatusLabel.done).toBe("Done");
    expect(reuseOutcomeLabel({ status: "done", reuse_status: "proven" })?.text).toBe("Proven");
    expect(reuseOutcomeLabel({ status: "done", reuse_status: "none" })?.text).toBe("Done · No reuse");
    expect(reuseOutcomeLabel({ status: "done", reuse_status: "unassessed" })?.text).toBe("Done · Reuse unassessed");
    expect(reuseOutcomeLabel({ status: "done" })?.text).toBe("Done");
    expect(reuseOutcomeLabel({ status: "active", reuse_status: null })).toBeNull();
    expect(cardStatusLabel("cancelled").text).toBe("Cancelled on board");
    expect(cardStatusLabel("inReview").text).toBe("In review");
    expect(cardStatusLabel("todo").text).toBe("todo");
  });
});

describe("addProject", () => {
  it("returns the existing project with its title when the key is taken", async () => {
    const client = createMockClient(new MockBackend());
    const created = await addProject(client, " murr ", "Мурр");
    expect(created).toMatchObject({ key: "murr", title: "Мурр" });
    expect(await addProject(client, "murr", "Other title")).toEqual(created);
  });
});

describe("trash", () => {
  const all = { query: "", project: null, type: null, includeArchived: true } as const;

  it("hides trashed notes from the feed and search, restores them and deletes them forever", async () => {
    const client = createMockClient(new MockBackend());
    const seeded = await fetchTrash(client);
    expect(seeded.map((n) => n.title)).toEqual(["Tail a Supabase function log"]);
    expect((await fetchFeed(client, all)).some((n) => n.id === seeded[0]?.id)).toBe(false);

    const note = await createNote(client, null);
    await setNoteTrashed(client, note.id, true);
    expect((await fetchFeed(client, all)).some((n) => n.id === note.id)).toBe(false);
    expect(await fetchFeed(client, { ...all, query: "Untitled" })).toEqual([]);
    // Trashing is not an edit: the version an open editor holds still saves.
    expect(await updateNote(client, note.id, note.version, { title: "Still mine" })).not.toBeNull();

    await setNoteTrashed(client, note.id, false);
    expect((await fetchFeed(client, all)).some((n) => n.id === note.id)).toBe(true);
    // Delete forever skips live notes.
    expect(await deleteNotesForever(client, [note.id, ...seeded.map((n) => n.id)])).toBe(1);
    expect(await fetchTrash(client)).toEqual([]);
  });
});

describe("fetchPages", () => {
  const source = Array.from({ length: 141 }, (_, i) => i);
  const pager = (calls: [number, number][]) => (from: number, to: number) => {
    calls.push([from, to]);
    return Promise.resolve({ data: source.slice(from, to + 1), error: null });
  };

  it("loads every row past one server page (141 notes, not 100)", async () => {
    const calls: [number, number][] = [];
    expect(await fetchPages(pager(calls), 100)).toEqual(source);
    expect(calls).toEqual([
      [0, 99],
      [100, 199],
    ]);
  });

  it("stops at FEED_LIMIT and surfaces errors", async () => {
    const endless = (from: number, to: number) => Promise.resolve({ data: Array.from({ length: to - from + 1 }, () => 0), error: null });
    expect(await fetchPages(endless)).toHaveLength(FEED_LIMIT);
    await expect(fetchPages(() => Promise.resolve({ data: null, error: { message: "boom" } }))).rejects.toThrow("boom");
  });
});
