import { describe, expect, it } from "vitest";
import { TRASH_RETENTION_DAYS } from "./constants.ts";
import { trashDaysLeft } from "./trash.ts";

describe("trashDaysLeft", () => {
  const deleted = "2026-01-01T12:00:00.000Z";

  it("counts the full retention right after trashing", () => {
    expect(trashDaysLeft(deleted, new Date(deleted))).toBe(TRASH_RETENTION_DAYS);
  });

  it("rounds a partial day up", () => {
    expect(trashDaysLeft(deleted, new Date("2026-01-02T13:00:00.000Z"))).toBe(29);
    expect(trashDaysLeft(new Date(deleted), new Date("2026-01-31T11:59:00.000Z"))).toBe(1);
  });

  it("never goes below zero", () => {
    expect(trashDaysLeft(deleted, new Date("2026-01-31T12:00:00.000Z"))).toBe(0);
    expect(trashDaysLeft(deleted, new Date("2026-03-01T00:00:00.000Z"))).toBe(0);
  });
});
