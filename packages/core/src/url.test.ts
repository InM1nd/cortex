import { describe, expect, it } from "vitest";
import { isSafeExternalUrl, validateServerUrl } from "./url.ts";

describe("validateServerUrl", () => {
  it.each([
    ["https://cortex.example.ts.net:8443/", "https://cortex.example.ts.net:8443"],
    ["  https://abc.supabase.co  ", "https://abc.supabase.co"],
    ["http://localhost:54321", "http://localhost:54321"],
    ["http://127.0.0.1:8000/", "http://127.0.0.1:8000"],
    ["https://host.example.com/base/", "https://host.example.com/base"],
  ])("accepts %s", (input, url) => {
    expect(validateServerUrl(input)).toEqual({ ok: true, url });
  });

  it.each([
    "",
    "cortex",
    "http://cortex.example.com",
    "http://192.168.1.10:8000",
    "http://localhost.evil.com",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,<script>1</script>",
    "ftp://example.com",
    "https://user:pass@example.com",
    "https://user@example.com",
    "https://example.com/?redirect=x",
    "https://example.com/#x",
    "https://exa mple.com",
    "https://example.com/\u0000",
  ])("rejects %j", (input) => {
    const result = validateServerUrl(input);
    expect(result.ok).toBe(false);
  });
});

describe("isSafeExternalUrl", () => {
  it("allows only http(s)", () => {
    expect(isSafeExternalUrl("https://example.com/a?b=c#d")).toBe(true);
    expect(isSafeExternalUrl("http://example.com")).toBe(true);
    for (const bad of [
      "javascript:alert(1)",
      " JavaScript:alert(1)",
      "java\tscript:alert(1)",
      "vbscript:x",
      "data:text/html,x",
      "file:///etc/passwd",
      "mailto:alice@example.com",
      "https://user:pass@example.com",
      "relative/path",
      "",
    ]) {
      expect(isSafeExternalUrl(bad)).toBe(false);
    }
  });
});
