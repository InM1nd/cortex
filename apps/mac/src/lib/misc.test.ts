import { describe, expect, it } from "vitest";
import { groupNotes } from "../labels.ts";
import { parseRoute } from "../state/route.ts";
import { normalizeConnection } from "./config.ts";
import { guessMime } from "./files.ts";
import { localSearch, type NoteIndexRow } from "./notes.ts";
import { rankProjects } from "./projectActivity.ts";
import { micErrorMessage, pickAudioMime } from "./recorder.ts";
import { acceleratorFromEvent, prettyShortcut } from "./shortcut.ts";

const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("shortcut", () => {
  it("builds tauri accelerators from key codes", () => {
    expect(acceleratorFromEvent(key("Space", { altKey: true, shiftKey: true }))).toBe("Alt+Shift+Space");
    expect(acceleratorFromEvent(key("KeyK", { metaKey: true, shiftKey: true }))).toBe("Command+Shift+K");
    expect(acceleratorFromEvent(key("Digit1", { ctrlKey: true }))).toBe("Control+1");
    expect(acceleratorFromEvent(key("KeyK"))).toBeNull();
    expect(acceleratorFromEvent(key("ShiftLeft", { shiftKey: true }))).toBeNull();
    expect(prettyShortcut("Alt+Shift+Space")).toBe("⌥⇧Space");
  });
});

describe("recorder", () => {
  it("prefers mp4 (WKWebView) and falls back to webm", () => {
    expect(pickAudioMime(() => true)).toBe("audio/mp4");
    expect(pickAudioMime((t) => t.startsWith("audio/webm"))).toBe("audio/webm;codecs=opus");
    expect(pickAudioMime(() => false)).toBeNull();
  });

  it("explains denied microphone access", () => {
    expect(micErrorMessage(new DOMException("denied", "NotAllowedError"))).toContain("Microphone");
    expect(micErrorMessage(new DOMException("none", "NotFoundError"))).toBe("No microphone found");
  });
});

describe("routing, config, files", () => {
  it("parses hash routes", () => {
    const id = "0b3c9a52-4e1f-4c2a-9d7e-2f6a1b8c3d4e";
    expect(parseRoute(`#/notes/${id}?promote=1`)).toEqual({ view: "notes", noteId: id, promote: true, project: null });
    // Hash comes from anywhere (links, other apps): a non-UUID id never reaches a query.
    for (const bad of ["abc", "1%20or%201=1", "..%2F..", `${id}x`]) expect(parseRoute(`#/notes/${bad}`)).toMatchObject({ noteId: null });
    expect(parseRoute("#/notes?project=inm1nd%2Fcortex")).toEqual({ view: "notes", noteId: null, promote: false, project: "inm1nd/cortex" });
    // Pre-redesign hashes keep working.
    expect(parseRoute("#/harvest")).toEqual({ view: "review" });
    expect(parseRoute("#/graph")).toEqual({ view: "map" });
    expect(parseRoute("#/projects")).toEqual({ view: "projects" });
    expect(parseRoute("#/trash")).toEqual({ view: "trash" });
    expect(parseRoute("")).toEqual({ view: "review" });
  });

  it("normalizes connection config", () => {
    expect(normalizeConnection({ url: " https://cortex.example.ts.net:8443/ ", anonKey: "x".repeat(30) })).toEqual({
      url: "https://cortex.example.ts.net:8443",
      anonKey: "x".repeat(30),
    });
    expect(normalizeConnection({ url: "cortex", anonKey: "x".repeat(30) })).toContain("https://");
    expect(normalizeConnection({ url: "http://cortex.example.com", anonKey: "x".repeat(30) })).toContain("https://");
    expect(normalizeConnection({ url: "javascript:alert(1)", anonKey: "x".repeat(30) })).toContain("https://");
  });

  it("guesses MIME types WKWebView leaves empty", () => {
    expect(guessMime("notes.md", "")).toBe("text/markdown");
    expect(guessMime("a.pdf", "application/pdf")).toBe("application/pdf");
    expect(guessMime("blob", "")).toBe("application/octet-stream");
  });
});

describe("localSearch", () => {
  const row = (id: string, title: string, extra: Partial<NoteIndexRow> = {}): NoteIndexRow => ({
    id,
    slug: id,
    title,
    summary: "",
    project_key: null,
    type: "note",
    status: "active",
    origin: "manual",
    tags: [],
    stale: false,
    token_estimate: 1,
    updated_at: "2026-12-01T00:00:00Z",
    ...extra,
  });
  const notes = [row("a", "Supabase RLS"), row("b", "Tauri трей", { tags: ["mac"] }), row("c", "RLS архив", { status: "archived" })];

  it("matches every word across title, tags and slug, respecting filters", () => {
    const filter = { query: "rls", project: null, type: null, includeArchived: false };
    expect(localSearch(notes, filter).map((n) => n.id)).toEqual(["a"]);
    expect(localSearch(notes, { ...filter, includeArchived: true }).map((n) => n.id)).toEqual(["a", "c"]);
    expect(localSearch(notes, { ...filter, query: "ТРЕЙ mac" }).map((n) => n.id)).toEqual(["b"]);
  });
});

describe("groupNotes", () => {
  const now = new Date("2026-12-05T12:00:00");
  const notes = [
    { id: "1", updated_at: "2026-12-05T09:00:00", project_key: "b", type: "task" as const },
    { id: "2", updated_at: "2026-12-04T09:00:00", project_key: null, type: "idea" as const },
    { id: "3", updated_at: "2026-11-01T09:00:00", project_key: "a", type: "task" as const },
  ];
  const ids = (groups: { key: string; notes: { id: string }[] }[]) => groups.map((g) => `${g.key}:${g.notes.map((n) => n.id).join("")}`);

  it("groups by day, project order (no project last) and type order", () => {
    expect(ids(groupNotes(notes, "date", { now }))).toEqual(["Today:1", "Yesterday:2", "Earlier:3"]);
    expect(ids(groupNotes(notes, "project", { projectOrder: ["a", "b"] }))).toEqual(["a:3", "b:1", "\u0000none:2"]);
    expect(ids(groupNotes(notes, "type", { typeOrder: ["idea", "task"] }))).toEqual(["idea:2", "task:13"]);
    expect(ids(groupNotes(notes, "none"))).toEqual(["all:123"]);
  });
});

describe("rankProjects", () => {
  it("orders by newest live note, empty projects last by name, and ignores archived notes", () => {
    const note = (id: string, project_key: string | null, updated_at: string, status = "active") => ({ id, title: id, project_key, updated_at, status }) as never;
    const ranked = rankProjects(
      [{ key: "z-empty" }, { key: "old" }, { key: "fresh" }, { key: "a-empty" }, { key: "only-archived" }],
      [note("1", "old", "2026-01-01T00:00:00Z"), note("2", "fresh", "2026-03-01T00:00:00Z"), note("3", "old", "2026-02-01T00:00:00Z"), note("4", "only-archived", "2026-05-01T00:00:00Z", "archived"), note("5", null, "2026-06-01T00:00:00Z")],
      (key) => key,
    );
    expect(ranked.map((r) => r.project.key)).toEqual(["fresh", "old", "a-empty", "only-archived", "z-empty"]);
    expect(ranked[1]).toMatchObject({ notes: 2, lastActive: "2026-02-01T00:00:00Z", recent: [{ id: "3" }, { id: "1" }] });
  });
});
