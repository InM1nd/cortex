import { describe, expect, it } from "vitest";
import { parseRoute } from "../state/route.ts";
import { normalizeConnection } from "./config.ts";
import { guessMime } from "./files.ts";
import { localSearch, type NoteIndexRow } from "./notes.ts";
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
    expect(micErrorMessage(new DOMException("denied", "NotAllowedError"))).toContain("Микрофон");
    expect(micErrorMessage(new DOMException("none", "NotFoundError"))).toBe("Микрофон не найден");
  });
});

describe("routing, config, files", () => {
  it("parses hash routes", () => {
    expect(parseRoute("#/notes/abc?promote=1")).toEqual({ view: "notes", noteId: "abc", promote: true });
    expect(parseRoute("#/notes")).toEqual({ view: "notes", noteId: null, promote: false });
    expect(parseRoute("#/harvest")).toEqual({ view: "harvest" });
    expect(parseRoute("")).toEqual({ view: "inbox" });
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
