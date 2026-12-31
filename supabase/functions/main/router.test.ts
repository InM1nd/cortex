import { assertEquals } from "@std/assert";
import { resolveFunctionName } from "./router.ts";

Deno.test("router resolves allowed function names", () => {
  assertEquals(resolveFunctionName("/search"), "search");
  assertEquals(resolveFunctionName("/process-capture"), "process-capture");
  assertEquals(resolveFunctionName("/process-file/"), "process-file");
  assertEquals(resolveFunctionName("/embed/extra/path"), "embed");
  assertEquals(resolveFunctionName("/functions/v1/search"), "search");
  assertEquals(resolveFunctionName("/functions/v1/transcribe"), "transcribe");
  assertEquals(resolveFunctionName("/functions/v1/provider-keys"), "provider-keys");
});

Deno.test("router rejects everything else", () => {
  assertEquals(resolveFunctionName("/"), null);
  assertEquals(resolveFunctionName("/main"), null);
  assertEquals(resolveFunctionName("/_shared"), null);
  assertEquals(resolveFunctionName("/../etc"), null);
  assertEquals(resolveFunctionName("/functions/v1"), null);
});
