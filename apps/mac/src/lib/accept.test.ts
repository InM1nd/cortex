import { describe, expect, it } from "vitest";
import { MAX_NOTE_BYTES, SLUG_MAX_LENGTH, type TablesInsert, type TriageProposedItem } from "@cortex/core";
import {
  acceptProposal,
  assignNewProject,
  buildLinkInserts,
  buildNoteInsert,
  draftCounters,
  draftFromProposal,
  parseTags,
  resolveNewProject,
  slugCandidate,
  suggestedProjects,
  validateDraft,
  type AcceptApi,
  type DbError,
} from "./accept.ts";

const CAPTURE = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

const proposal: TriageProposedItem = {
  type: "idea",
  project_key: "github.com/me/cortex",
  title: "Голосовой захват из шторки",
  summary: "Плитка Quick Settings открывает запись",
  body_md: "## Идея\nПлитка → `cortex://capture?mode=voice`",
  tags: ["android", "capture"],
  links: [
    { note_id: OTHER, kind: "relates", reason: "тоже про захват" },
    { note_id: OTHER, kind: "relates", reason: "дубль" },
  ],
  confidence: 0.9,
};

class FakeApi implements AcceptApi {
  notes: TablesInsert<"notes">[] = [];
  links: TablesInsert<"links">[] = [];
  status: string | null = null;
  takenSlugs = new Set<string>();
  linkError: DbError | null = null;

  async upsertNote(row: TablesInsert<"notes">) {
    if (this.takenSlugs.has(row.slug)) {
      return { error: { code: "23505", message: "duplicate key value violates notes_owner_project_slug_key" } };
    }
    this.notes.push(row);
    return { id: `note-${this.notes.length}` };
  }
  async insertLink(row: TablesInsert<"links">) {
    this.links.push(row);
    return this.linkError;
  }
  async setCaptureStatus(_id: string, status: "accepted" | "discarded") {
    this.status = status;
    return null;
  }
}

describe("proposal acceptance", () => {
  it("builds a valid note insert with capture provenance and an idempotent dedupe key", () => {
    const draft = draftFromProposal(proposal);
    expect(buildNoteInsert(draft, CAPTURE, 0, "golosovoy-zakhvat-iz-shtorki")).toEqual({
      project_key: "github.com/me/cortex",
      slug: "golosovoy-zakhvat-iz-shtorki",
      type: "idea",
      title: "Голосовой захват из шторки",
      summary: "Плитка Quick Settings открывает запись",
      body_md: proposal.body_md,
      tags: ["android", "capture"],
      status: "active",
      origin: "capture",
      capture_id: CAPTURE,
      dedupe_key: `capture:${CAPTURE}:0`,
    });
  });

  it("keeps only enabled, unique, non-self links as confirmed user-accepted rows", () => {
    const draft = draftFromProposal(proposal);
    expect(buildLinkInserts("note-1", draft.links)).toEqual([
      { from_id: "note-1", to_id: OTHER, kind: "relates", created_by: "llm", confirmed: true, reason: "тоже про захват" },
    ]);
    expect(buildLinkInserts(OTHER, draft.links)).toEqual([]);
    expect(buildLinkInserts("note-1", draft.links.map((l) => ({ ...l, enabled: false })))).toEqual([]);
  });

  it("suffixes the slug on collision and stays within the slug length limit", async () => {
    expect(slugCandidate("abc", 0)).toBe("abc");
    expect(slugCandidate("abc", 1)).toBe("abc-2");
    const long = "a".repeat(SLUG_MAX_LENGTH);
    expect(slugCandidate(long, 9)).toHaveLength(SLUG_MAX_LENGTH);
    expect(slugCandidate(long, 9).endsWith("-10")).toBe(true);

    const api = new FakeApi();
    api.takenSlugs.add("golosovoy-zakhvat-iz-shtorki");
    api.takenSlugs.add("golosovoy-zakhvat-iz-shtorki-2");
    const result = await acceptProposal(api, CAPTURE, [draftFromProposal(proposal)]);
    expect(result.noteIds).toEqual(["note-1"]);
    expect(api.notes[0]?.slug).toBe("golosovoy-zakhvat-iz-shtorki-3");
    expect(api.links).toHaveLength(1);
    expect(api.status).toBe("accepted");
  });

  it("accepts only included items and tolerates links to deleted notes", async () => {
    const api = new FakeApi();
    api.linkError = { code: "23503", message: "violates foreign key links_to_fk" };
    const drafts = [draftFromProposal(proposal), { ...draftFromProposal(proposal), title: "Второе", include: false }];
    const result = await acceptProposal(api, CAPTURE, drafts);
    expect(api.notes).toHaveLength(1);
    expect(result.skippedLinks).toBe(1);
  });

  it("validates title, summary length and body byte size before writing anything", async () => {
    const draft = draftFromProposal(proposal);
    expect(validateDraft(draft)).toEqual([]);
    expect(validateDraft({ ...draft, title: "  " })).toEqual(["Title is required (max 200 characters)"]);
    expect(validateDraft({ ...draft, summary: "я".repeat(161) })).toEqual(["Summary is longer than 160 characters"]);
    // Cyrillic is 2 bytes per char: 3001 chars exceed 6000 bytes.
    const body = "ж".repeat(MAX_NOTE_BYTES / 2 + 1);
    expect(validateDraft({ ...draft, body_md: body })).toEqual([`Body is larger than ${MAX_NOTE_BYTES} B`]);
    expect(draftCounters({ summary: "ёж", body_md: body })).toEqual({ summaryChars: 2, bodyBytes: MAX_NOTE_BYTES + 2 });

    const api = new FakeApi();
    await expect(acceptProposal(api, CAPTURE, [{ ...draft, body_md: body }])).rejects.toThrow(/6000/);
    expect(api.notes).toHaveLength(0);
    expect(api.status).toBeNull();
  });

  it("surfaces non-collision database errors", async () => {
    const api = new FakeApi();
    api.upsertNote = async () => ({ error: { code: "23514", message: "notes_body_bytes" } });
    await expect(acceptProposal(api, CAPTURE, [draftFromProposal(proposal)])).rejects.toThrow("notes_body_bytes");
  });

  describe("suggested new project", () => {
    const murr = { key: "murr", title: "Мурр" };
    const suggested = () => draftFromProposal({ ...proposal, project_key: null, new_project: murr });

    it("stays out of the note insert, which has no project until the user confirms", async () => {
      const api = new FakeApi();
      await acceptProposal(api, CAPTURE, [suggested()]);
      expect(api.notes[0]).not.toHaveProperty("new_project");
      expect(api.notes[0]?.project_key).toBeNull();
      // Proposals from older servers have no new_project at all.
      expect(draftFromProposal(proposal).new_project).toBeNull();
    });

    it("resolves to a project that exists by now and is left alone otherwise", () => {
      const repo = { key: "github.com/inm1nd/murr", title: "github.com/inm1nd/murr", aliases: [] };
      expect(resolveNewProject(suggested(), [repo])).toMatchObject({ project_key: repo.key, new_project: null });
      expect(resolveNewProject(suggested(), [])).toMatchObject({ project_key: null, new_project: murr });
      expect(resolveNewProject({ ...suggested(), project_key: "other" }, [])).toMatchObject({ project_key: "other", new_project: null });
    });

    it("groups notes per suggestion and assigns them all, even under an edited key", () => {
      const other = { ...suggested(), new_project: { key: "purr", title: "Purr" } };
      const drafts = [suggested(), other, suggested(), { ...suggested(), include: false }, draftFromProposal(proposal)];
      expect(suggestedProjects(drafts)).toEqual([
        { ...murr, count: 2 },
        { key: "purr", title: "Purr", count: 1 },
      ]);
      const assigned = assignNewProject(drafts, "murr", "murr-app");
      expect(assigned.map((d) => d.project_key)).toEqual(["murr-app", null, "murr-app", "murr-app", "github.com/me/cortex"]);
      expect(suggestedProjects(assigned)).toEqual([{ key: "purr", title: "Purr", count: 1 }]);
    });
  });

  it("parses tag input", () => {
    expect(parseTags("Android, #capture,, android\nидея")).toEqual(["android", "capture", "идея"]);
  });
});
