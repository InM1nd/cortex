import { describe, expect, it } from "vitest";
import { createChunkedStorage, type KeyValueStore } from "./secureStorage";

function memoryKv(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItemAsync: async (key) => data.get(key) ?? null,
    setItemAsync: async (key, value) => {
      data.set(key, value);
    },
    deleteItemAsync: async (key) => {
      data.delete(key);
    },
  };
}

describe("chunked secure storage", () => {
  it("round-trips values larger than one chunk and shrinks cleanly", async () => {
    const kv = memoryKv();
    const storage = createChunkedStorage(kv, 10);
    const session = "x".repeat(35);
    await storage.setItem("sb-auth", session);
    expect(kv.data.get("sb-auth.n")).toBe("4");
    expect(await storage.getItem("sb-auth")).toBe(session);

    await storage.setItem("sb-auth", "short");
    expect([...kv.data.keys()].sort()).toEqual(["sb-auth.0", "sb-auth.n"]);
    expect(await storage.getItem("sb-auth")).toBe("short");

    await storage.removeItem("sb-auth");
    expect(kv.data.size).toBe(0);
    expect(await storage.getItem("sb-auth")).toBeNull();
  });

  it("treats a torn write as no session", async () => {
    const kv = memoryKv();
    const storage = createChunkedStorage(kv, 10);
    await storage.setItem("k", "y".repeat(25));
    kv.data.delete("k.1");
    expect(await storage.getItem("k")).toBeNull();
  });
});
