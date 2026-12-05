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
    ["", "empty"],
    ["cortex", "not-https"],
    ["http://cortex.example.com", "http-non-local"],
    ["http://192.168.1.10:8000", "http-non-local"],
    ["http://localhost.evil.com", "http-non-local"],
    ["javascript:alert(1)", "not-https"],
    ["file:///etc/passwd", "not-https"],
    ["data:text/html,<script>1</script>", "not-https"],
    ["ftp://example.com", "not-https"],
    ["https://user:pass@example.com", "credentials"],
    ["https://user@example.com", "credentials"],
    ["https://example.com/?redirect=x", "query"],
    ["https://example.com/#x", "query"],
    ["https://exa mple.com", "invalid-chars"],
    ["https://example.com/\u0000", "invalid-chars"],
  ] as const)("rejects %j as %s", (input, reason) => {
    const result = validateServerUrl(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(reason);
  });

  it("returns English error messages", () => {
    const error = (input: string) => {
      const result = validateServerUrl(input);
      return result.ok ? null : result.error;
    };
    expect(error(" ")).toBe("Enter the server URL");
    expect(error("https://exa mple.com")).toBe("The URL contains invalid characters");
    expect(error("cortex")).toBe("The URL must start with https://");
    expect(error("http://cortex.example.com")).toBe("Use https:// (http:// is only allowed for localhost)");
    expect(error("https://user:pass@example.com")).toBe("The URL must not contain a username or password");
    expect(error("https://example.com/?a=b")).toBe("The URL must not contain ? or #");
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
