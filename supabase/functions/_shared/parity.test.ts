// Functions deploy without the monorepo, so _shared copies @cortex/core; this keeps the copies honest.
import { assertEquals } from "@std/assert";
import * as core from "../../../packages/core/src/index.ts";
import * as budget from "./budget.ts";
import * as shared from "./schemas.ts";
import { validItem } from "./test_helpers.ts";

Deno.test("parity: constants and enums match @cortex/core", () => {
  assertEquals(shared.MAX_NOTE_BYTES, core.MAX_NOTE_BYTES);
  assertEquals(shared.MAX_INDEX_BYTES, core.MAX_INDEX_BYTES);
  assertEquals(shared.MAX_SUMMARY_CHARS, core.MAX_SUMMARY_CHARS);
  assertEquals(shared.MAX_ATTACHMENT_BYTES, core.MAX_ATTACHMENT_BYTES);
  assertEquals(shared.EMBEDDING_DIMENSIONS, core.EMBEDDING_DIMENSIONS);
  assertEquals(shared.NoteTypeSchema.options, core.NoteTypeSchema.options);
  assertEquals(shared.NoteStatusSchema.options, core.NoteStatusSchema.options);
  assertEquals(shared.NoteReuseStatusSchema.options, core.NoteReuseStatusSchema.options);
  assertEquals(shared.CaptureStatusSchema.options, core.CaptureStatusSchema.options);
  assertEquals(shared.CaptureSourceSchema.options, core.CaptureSourceSchema.options);
  assertEquals(shared.LinkKindSchema.options, core.LinkKindSchema.options);
  assertEquals(shared.AttachmentStatusSchema.options, core.AttachmentStatusSchema.options);
  assertEquals(shared.TriageProviderSchema.options, core.TriageProviderSchema.options);
  assertEquals(shared.TriageEffortSchema.options, core.TriageEffortSchema.options);
  const { owner_id: _o, updated_at: _u, ...coreDefaults } = {
    ...core.DEFAULT_SETTINGS,
    owner_id: "",
    updated_at: "",
  };
  assertEquals(shared.DEFAULT_SETTINGS, coreDefaults);
});

Deno.test("parity: TriageResult validation agrees on edge cases", () => {
  const cases = [
    { items: [validItem()] },
    { items: [] },
    { items: [validItem({ summary: "s".repeat(160) })] },
    { items: [validItem({ summary: "s".repeat(161) })] },
    { items: [validItem({ body_md: "a".repeat(6000) })] },
    { items: [validItem({ body_md: "я".repeat(3001) })] },
    { items: [validItem({ confidence: 1.01 })] },
    { items: [validItem({ project_key: "" })] },
  ];
  for (const sample of cases) {
    assertEquals(
      shared.TriageResultSchema.safeParse(sample).success,
      core.TriageResultSchema.safeParse(sample).success,
      JSON.stringify(sample).slice(0, 80),
    );
  }
});

Deno.test("parity: budget helpers match", () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, content: "я".repeat((i * 7) % 13) }));
  assertEquals(budget.packNotesWithinBudget(items, 50), core.packNotesWithinBudget(items, 50));
  const row = {
    id: "n",
    type: "rule",
    project_key: null,
    stale: true,
    title: "T",
    summary: "S",
    token_estimate: 3,
  };
  assertEquals(budget.formatSearchLine(row), core.formatSearchLine(row));
  assertEquals(budget.estimateTokens("привет"), core.estimateTokens("привет"));
});
