import { afterEach, describe, expect, it, vi } from "vitest";
import { countProposed, createDebouncer, isSyncing, pruneDrafts, upsertProject } from "./workspace";

describe("workspace helpers", () => {
  it("counts captures ready for review", () => {
    expect(countProposed([{ status: "proposed" }, { status: "queued" }, { status: "proposed" }, { status: "failed" }])).toBe(2);
    expect(countProposed([])).toBe(0);
  });

  it("reports syncing only while an item is sending", () => {
    expect(isSyncing([{ state: "pending" }, { state: "failed" }])).toBe(false);
    expect(isSyncing([{ state: "pending" }, { state: "sending" }])).toBe(true);
  });

  it("upserts projects sorted by key", () => {
    const list = [{ key: "b", title: "B" }, { key: "d", title: "D" }];
    expect(upsertProject(list, { key: "c", title: "C" }).map((p) => p.key)).toEqual(["b", "c", "d"]);
    expect(upsertProject(list, { key: "b", title: "B2" })).toEqual([{ key: "b", title: "B2" }, { key: "d", title: "D" }]);
  });

  it("keeps drafts while their capture stays proposed", () => {
    const drafts = { a: "edit-a", b: "edit-b" };
    const same = pruneDrafts(drafts, [
      { id: "a", status: "proposed" },
      { id: "b", status: "proposed" },
      { id: "c", status: "queued" },
    ]);
    expect(same).toBe(drafts);
    expect(pruneDrafts(drafts, [{ id: "a", status: "proposed" }, { id: "b", status: "failed" }])).toEqual({ a: "edit-a" });
    expect(pruneDrafts(drafts, [])).toEqual({});
  });
});

describe("createDebouncer", () => {
  afterEach(() => vi.useRealTimers());

  it("coalesces bursts per key", () => {
    vi.useFakeTimers();
    const debouncer = createDebouncer(400);
    const captures = vi.fn();
    const notes = vi.fn();
    for (let i = 0; i < 5; i++) {
      debouncer.schedule("captures", captures);
      vi.advanceTimersByTime(100);
    }
    debouncer.schedule("notes", notes);
    expect(captures).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(captures).toHaveBeenCalledTimes(1);
    expect(notes).toHaveBeenCalledTimes(1);
  });

  it("cancel drops pending calls", () => {
    vi.useFakeTimers();
    const debouncer = createDebouncer(400);
    const fn = vi.fn();
    debouncer.schedule("x", fn);
    debouncer.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
  });
});
