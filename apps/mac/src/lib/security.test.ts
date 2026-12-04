import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import tauriConf from "../../src-tauri/tauri.conf.json" with { type: "json" };
import capabilities from "../../src-tauri/capabilities/default.json" with { type: "json" };
import { Markdown } from "../components/Markdown.tsx";
import { normalizeConnection } from "./config.ts";
import { openExternal, safeMarkdownUrl } from "./links.ts";

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("markdown rendering", () => {
  it("drops dangerous link schemes", () => {
    for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "vbscript:msgbox(1)", "data:text/html;base64,PHNjcmlwdD4=", "file:///etc/passwd"]) {
      const html = render(`[click](${href})`);
      expect(html, href).not.toMatch(/href=/);
      expect(html.toLowerCase(), href).not.toContain(href.slice(0, 8).toLowerCase());
      expect(safeMarkdownUrl(href)).toBe("");
    }
    expect(render("[ok](https://example.com/a)")).toContain('href="https://example.com/a"');
    expect(render("<https://example.com>")).toContain('rel="noreferrer noopener"');
  });

  it("never renders raw HTML", () => {
    const html = render('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n<iframe src="https://evil"></iframe>\n\n<a href="javascript:alert(1)">x</a>');
    for (const bad of ["<script", "<img", "onerror", "<iframe", "javascript:"]) expect(html).not.toContain(bad);
  });

  it("drops dangerous image sources", () => {
    const html = render("![x](javascript:alert(1)) ![y](data:image/svg+xml;base64,PHN2Zz4=) ![z](data:image/svg+xml,<svg onload=alert(1)>)");
    expect(html).not.toContain("javascript:");
    expect(html).not.toMatch(/src="data:/);
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("onload");
  });

  it("openExternal refuses non-http(s) URLs before reaching the shell", async () => {
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "smb://host/share"]) {
      await expect(openExternal(url), url).rejects.toThrow(/заблокирована/);
    }
  });
});

describe("server URL validation", () => {
  it("normalizeConnection uses validateServerUrl", () => {
    const key = "x".repeat(30);
    expect(normalizeConnection({ url: "http://localhost:54321/", anonKey: key })).toEqual({ url: "http://localhost:54321", anonKey: key });
    for (const url of ["http://cortex.example.com", "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@cortex.example.com"]) {
      expect(typeof normalizeConnection({ url, anonKey: key }), url).toBe("string");
    }
  });
});

describe("Tauri hardening", () => {
  const csp = tauriConf.app.security.csp;

  it("ships a strict CSP", () => {
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toMatch(/object-src 'none'/);
    // No cleartext connections to remote hosts.
    expect(csp).not.toMatch(/connect-src[^;]*\shttp:(\s|;|$)/);
    expect(csp).not.toMatch(/connect-src[^;]*\sws:(\s|;|$)/);
  });

  it("scopes the opener to http(s) URLs only", () => {
    const opener = capabilities.permissions.find((p) => typeof p === "object" && p.identifier === "opener:allow-open-url") as
      | { allow: { url: string }[] }
      | undefined;
    expect(opener?.allow.map((a) => a.url).sort()).toEqual(["http://*", "https://*"]);
    expect(capabilities.permissions).not.toContain("opener:default");
    expect(capabilities.permissions).not.toContain("shell:allow-open");
  });

  it("verifies signed updates from GitHub Releases", () => {
    expect(tauriConf.bundle.createUpdaterArtifacts).toBe(true);
    expect(tauriConf.plugins.updater.endpoints).toEqual(["https://github.com/InM1nd/cortex/releases/latest/download/latest.json"]);
    const pubkey = atob(tauriConf.plugins.updater.pubkey);
    expect(pubkey).toMatch(/^untrusted comment: minisign public key/);
    expect(pubkey).not.toMatch(/secret|private/i);
  });
});
