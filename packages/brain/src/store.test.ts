import { afterEach, describe, expect, it, vi } from "vitest";
import { createCortexClient, type Session } from "./auth.ts";
import { planLinkWrites, SupabaseStore } from "./store.ts";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003";

describe("planLinkWrites", () => {
  const existing = (reason: string | null, confirmed = true) => [{ from_id: A, to_id: B, kind: "relates" as const, reason, confirmed }];
  const row = (reason?: string, confirmed?: boolean) => ({
    from_id: A,
    to_id: B,
    kind: "relates" as const,
    ...(reason === undefined ? {} : { reason }),
    ...(confirmed === undefined ? {} : { confirmed }),
  });
  const patches = (...args: Parameters<typeof planLinkWrites>) => planLinkWrites(...args).updates.map((u) => u.patch);

  it("keeps a stored reason unless overwriting with a non-empty one", () => {
    expect(patches([row("wikilink")], existing("Precise"))).toEqual([]);
    expect(patches([row("wikilink")], existing(null))).toEqual([{ reason: "wikilink" }]);
    expect(patches([row("New")], existing("Precise"), true)).toEqual([{ reason: "New" }]);
    expect(patches([row("")], existing("Precise"), true)).toEqual([]);
    expect(patches([row()], existing("Precise"), true)).toEqual([]);
  });

  it("confirms a proposed link, and un-confirms only when overwriting", () => {
    expect(patches([row("x", true)], existing("y", false))).toEqual([{ confirmed: true }]);
    expect(patches([row(undefined, false)], existing("y"))).toEqual([]);
    expect(patches([row(undefined, false)], existing("y"), true)).toEqual([{ confirmed: false }]);
  });

  it("dedupes inserts and gives every row the same keys", () => {
    const { inserts } = planLinkWrites([row(), row("r"), { from_id: A, to_id: C, kind: "implements" }], []);
    expect(inserts).toEqual([
      { from_id: A, to_id: B, kind: "relates", created_by: "agent", confirmed: true, reason: "r" },
      { from_id: A, to_id: C, kind: "implements", created_by: "agent", confirmed: true, reason: null },
    ]);
  });
});

describe("SupabaseStore links over PostgREST", () => {
  afterEach(() => vi.unstubAllGlobals());

  const session: Session = {
    url: "https://cortex.test",
    anonKey: "anon",
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: 0,
    userId: "u",
    email: null,
  };

  /** Answers each request with the next body and records what was asked. */
  function stub(...bodies: unknown[]) {
    const requests: { method: string; url: URL; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requests.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return Response.json(bodies.shift() ?? []);
    });
    return { requests, store: new SupabaseStore({ session, client: createCortexClient(session) }) };
  }

  it("reads links of both directions through the named foreign keys and drops trashed neighbours", async () => {
    const end = (slug: string, deleted_at: string | null = null) => ({ slug, title: slug.toUpperCase(), project_key: null, deleted_at });
    const base = { kind: "relates", reason: null, confirmed: true, created_by: "user" };
    const { requests, store } = stub([
      { ...base, from_id: A, to_id: B, from: end("a"), to: end("b") },
      { ...base, from_id: C, to_id: A, from: end("c", "2026-12-01"), to: end("a") },
    ]);
    expect(await store.listLinksForNotes([A, B])).toEqual([
      { ...base, from_id: A, to_id: B, note_id: A, direction: "out", slug: "b", title: "B", project_key: null },
      { ...base, from_id: A, to_id: B, note_id: B, direction: "in", slug: "a", title: "A", project_key: null },
    ]);
    const query = requests[0]?.url.searchParams;
    expect(query?.get("or")).toBe(`(from_id.in.(${A},${B}),to_id.in.(${A},${B}))`);
    expect(query?.get("select")).toContain("from:notes!links_from_fk(");
    expect(query?.get("select")).toContain("to:notes!links_to_fk(");
  });

  it("inserts missing links, patches changed ones by their full key and counts both", async () => {
    const { requests, store } = stub([{ from_id: A, to_id: B, kind: "relates", reason: "Old", confirmed: true }]);
    const written = await store.upsertLinks(
      [
        { from_id: A, to_id: B, kind: "relates", reason: "New" },
        { from_id: A, to_id: C, kind: "relates" },
      ],
      { overwriteReason: true },
    );
    expect(written).toBe(2);
    expect(requests.map((r) => r.method)).toEqual(["GET", "POST", "PATCH"]);
    expect(requests[1]?.body).toMatchObject([{ to_id: C, confirmed: true }]);
    expect(requests[2]?.body).toEqual({ reason: "New" });
    expect(Object.fromEntries(requests[2]?.url.searchParams ?? [])).toMatchObject({ from_id: `eq.${A}`, to_id: `eq.${B}`, kind: "eq.relates" });
  });

  it("never sends an unfiltered delete or status update", async () => {
    const { requests, store } = stub([{ kind: "relates" }], [{ id: A }]);
    expect(await store.deleteLinks([{ from_id: A, to_id: B }])).toBe(1);
    expect(await store.deleteLinks([])).toBe(0);
    expect(await store.updateNotesStatus([], "archived")).toEqual([]);
    expect(await store.updateNotesStatus([A], "archived")).toEqual([A]);
    expect(requests).toHaveLength(2);
    expect(Object.fromEntries(requests[0]?.url.searchParams ?? [])).toMatchObject({ from_id: `eq.${A}`, to_id: `eq.${B}` });
    expect(Object.fromEntries(requests[1]?.url.searchParams ?? [])).toMatchObject({ id: `in.(${A})`, deleted_at: "is.null" });
  });
});
