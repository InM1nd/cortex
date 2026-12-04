import { createClient } from "@supabase/supabase-js";
import { describe, expect, expectTypeOf, it } from "vitest";
import { type Database, type Tables, type TablesInsert, toPgVector } from "./database.ts";
import type { NoteType } from "./schemas.ts";

describe("Database types", () => {
  it("type-checks against supabase-js", () => {
    const client = createClient<Database>("http://localhost:54321", "anon-key");
    const notes = client.from("notes").select("id, type, token_estimate").eq("status", "active");
    type NotesResult = Awaited<typeof notes>;
    expectTypeOf<NonNullable<NotesResult["data"]>[number]>().toEqualTypeOf<{
      id: string;
      type: NoteType;
      token_estimate: number;
    }>();

    const search = client.rpc("search_notes", { p_query: "pooling", p_project_key: "cortex" });
    type SearchResult = Awaited<typeof search>;
    expectTypeOf<NonNullable<SearchResult["data"]>[number]["score"]>().toEqualTypeOf<number>();

    client.from("captures").upsert(
      { client_id: "c", source: "android", kind: "text", raw_text: "hi" },
      { onConflict: "owner_id,client_id", ignoreDuplicates: true },
    );
    expect(client).toBeDefined();
  });

  it("keeps generated columns out of inserts", () => {
    expectTypeOf<TablesInsert<"notes">>().toHaveProperty("token_estimate").toEqualTypeOf<undefined>();
    expectTypeOf<Tables<"notes">["token_estimate"]>().toEqualTypeOf<number>();
    // @ts-expect-error generated column
    const bad: TablesInsert<"notes"> = { slug: "s", type: "note", title: "t", token_estimate: 1 };
    expect(bad).toBeDefined();
  });

  it("formats pgvector literals", () => {
    expect(toPgVector([0.5, -1, 2])).toBe("[0.5,-1,2]");
  });
});
