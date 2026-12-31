import { describe, expect, it } from "vitest";
import { MAX_NOTE_BYTES } from "./constants.ts";
import {
  CaptureSchema,
  DEFAULT_SETTINGS,
  LinkSchema,
  NoteSchema,
  NoteTypeSchema,
  SearchNoteResultSchema,
  SettingsSchema,
  TriageProposedItemSchema,
  TriageResultSchema,
} from "./schemas.ts";

const OWNER = "a0000000-0000-4000-8000-00000000000a";
const NOTE = "6f1c2c9a-6b7e-4c1e-9d2a-0a1b2c3d4e5f";
const NOTE_2 = "7f1c2c9a-6b7e-4c1e-9d2a-0a1b2c3d4e5f";
const TS = "2026-12-04T10:00:00.000+00:00";

const item = {
  type: "idea",
  project_key: null,
  title: "Try pg_cron retries",
  summary: "Retry failed captures every five minutes",
  body_md: "Body",
  tags: ["supabase"],
  links: [{ note_id: NOTE, kind: "relates", reason: "same area" }],
  confidence: 0.8,
};

describe("enums", () => {
  it("NoteType covers capture, knowledge and project types", () => {
    expect(NoteTypeSchema.options).toEqual([
      "idea", "task", "note", "research",
      "solution", "pattern", "rule", "snippet", "decision", "template", "resource",
      "project",
    ]);
  });
});

describe("TriageResultSchema", () => {
  it("accepts a valid result", () => {
    expect(TriageResultSchema.parse({ items: [item] }).items[0]?.title).toBe("Try pg_cron retries");
  });

  it("requires at least one item", () => {
    expect(TriageResultSchema.safeParse({ items: [] }).success).toBe(false);
  });

  it("enforces summary chars and body bytes", () => {
    expect(TriageProposedItemSchema.safeParse({ ...item, summary: "s".repeat(160) }).success).toBe(true);
    expect(TriageProposedItemSchema.safeParse({ ...item, summary: "s".repeat(161) }).success).toBe(false);
    expect(TriageProposedItemSchema.safeParse({ ...item, body_md: "a".repeat(MAX_NOTE_BYTES) }).success).toBe(true);
    expect(TriageProposedItemSchema.safeParse({ ...item, body_md: "a".repeat(MAX_NOTE_BYTES + 1) }).success).toBe(false);
    // 3001 Cyrillic chars are 6002 bytes.
    expect(TriageProposedItemSchema.safeParse({ ...item, body_md: "я".repeat(3001) }).success).toBe(false);
  });

  it("normalizes new_project and drops a malformed one instead of failing the capture", () => {
    const parse = (new_project: unknown) => TriageProposedItemSchema.parse({ ...item, new_project }).new_project;
    expect(parse({ key: " Murr-App ", title: " Мурр " })).toEqual({ key: "murr-app", title: "Мурр" });
    expect(TriageProposedItemSchema.parse(item).new_project ?? null).toBeNull();
    for (const bad of [null, "murr", {}, { key: "мурр", title: "Мурр" }, { key: "a/b", title: "x" }, { key: "-a", title: "x" }, { key: "_shared", title: "x" }, { key: "a".repeat(81), title: "x" }, { key: "murr", title: " " }]) {
      expect(parse(bad)).toBeNull();
    }
  });

  it("rejects bad confidence, types and link kinds", () => {
    expect(TriageProposedItemSchema.safeParse({ ...item, confidence: 1.1 }).success).toBe(false);
    expect(TriageProposedItemSchema.safeParse({ ...item, confidence: -0.1 }).success).toBe(false);
    expect(TriageProposedItemSchema.safeParse({ ...item, type: "memo" }).success).toBe(false);
    expect(
      TriageProposedItemSchema.safeParse({ ...item, links: [{ note_id: NOTE, kind: "likes", reason: "" }] }).success,
    ).toBe(false);
    expect(TriageProposedItemSchema.safeParse({ ...item, title: "   " }).success).toBe(false);
  });
});

describe("row schemas", () => {
  const note = {
    id: NOTE,
    owner_id: OWNER,
    project_key: null,
    slug: "try-pg-cron",
    type: "idea",
    title: "Try pg_cron",
    summary: "",
    body_md: "",
    tags: [],
    status: "inbox",
    reuse_status: null,
    origin: "capture",
    capture_id: null,
    source: { repo_key: "github.com/a/b", path: "src/x.ts" },
    stale: false,
    dedupe_key: null,
    content_hash: null,
    token_estimate: 0,
    version: 1,
    created_at: TS,
    updated_at: TS,
    deleted_at: null,
  };

  it("parses a note row", () => {
    expect(NoteSchema.parse(note).source.repo_key).toBe("github.com/a/b");
    expect(NoteSchema.parse({ ...note, deleted_at: TS }).deleted_at).toBe(TS);
    expect(NoteSchema.safeParse({ ...note, version: 0 }).success).toBe(false);
    expect(NoteSchema.safeParse({ ...note, id: "nope" }).success).toBe(false);
    expect(NoteSchema.parse({ ...note, status: "done", reuse_status: "unassessed" }).reuse_status).toBe("unassessed");
    expect(NoteSchema.safeParse({ ...note, reuse_status: "maybe" }).success).toBe(false);
    expect(NoteSchema.safeParse({ ...note, reuse_status: undefined }).success).toBe(false);
  });

  it("parses a capture with a proposal", () => {
    const capture = CaptureSchema.parse({
      id: NOTE,
      owner_id: OWNER,
      client_id: NOTE_2,
      source: "android",
      kind: "text",
      raw_text: "idea",
      audio_path: null,
      transcript: null,
      status: "proposed",
      proposal: { items: [item] },
      error: null,
      retry_count: 0,
      created_at: TS,
      updated_at: TS,
    });
    expect(capture.proposal?.items).toHaveLength(1);
  });

  it("rejects self links", () => {
    const link = {
      owner_id: OWNER, from_id: NOTE, to_id: NOTE_2, kind: "relates",
      created_by: "llm", confirmed: false, reason: null, created_at: TS,
    };
    expect(LinkSchema.safeParse(link).success).toBe(true);
    expect(LinkSchema.safeParse({ ...link, to_id: NOTE }).success).toBe(false);
  });

  it("defaults match the settings schema", () => {
    expect(SettingsSchema.parse({ ...DEFAULT_SETTINGS, owner_id: OWNER, updated_at: TS }).triage_model).toBe(
      "claude-opus-5-5",
    );
  });

  it("parses search results", () => {
    const row = {
      id: NOTE, project_key: "cortex", slug: "s", type: "rule", title: "t", summary: "s", status: "active",
      stale: true, token_estimate: 3, tags: ["a"], score: 0.0327, updated_at: TS,
    };
    expect(SearchNoteResultSchema.parse(row).score).toBeCloseTo(0.0327);
  });
});
