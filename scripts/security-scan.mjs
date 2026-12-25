#!/usr/bin/env node
// Repo hygiene gate for a public repository: fails when a tracked (or new, not ignored) file holds
// a private key, an API token, a real-looking JWT, a personal tailnet host, a personal home path
// or a personal email, or when a secret-bearing file type is committed at all.
// A deliberate test fixture opts out per line with the marker `security-scan: allow`.
//   node scripts/security-scan.mjs        # exit 1 on findings
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ALLOW_MARKER = "security-scan: allow";
const PLACEHOLDER_USERS = new Set(["user", "username", "runner", "you", "me", "name", "example", "your-user", "ubuntu", "node", "app"]);

/** [rule, regex]; built so this file never matches itself. */
export const RULES = [
  ["private-key", new RegExp("-----BEGIN [A-Z0-9 ]*PRIVATE KEY" + "-----")],
  ["minisign-secret-key", new RegExp("untrusted comment: (minisign|rsign) (encrypted )?secret key")],
  ["anthropic-key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["openai-key", /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["aws-access-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}/],
  ["tailscale-host", /\b[a-z0-9-]+\.tail[0-9a-f]{4,}\.ts\.net\b/i],
  ["home-path", /(?:\/home|\/Users)\/([A-Za-z][A-Za-z0-9._-]*)\//],
  ["personal-email", /\b[A-Za-z0-9._%+-]+@(?:gmail|googlemail|yahoo|outlook|hotmail|live|icloud|me|proton|protonmail|yandex|mail|gmx)\.(?:com|ru|me|ch|net|de)\b/i],
];

/** Files that must never be committed, whatever they contain. */
export const FORBIDDEN_FILES = [
  /(^|\/)\.env(\.(?!example$)[^/]+)?$/,
  /\.(keystore|jks|p12|pfx|pem|key)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/,
  /(^|\/)\.credentials$/,
  /(^|\/)tauri-updater\.key$/,
  /(^|\/)google-services\.json$/,
];

export function scanText(path, text) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.includes(ALLOW_MARKER)) return;
    for (const [rule, regex] of RULES) {
      const match = regex.exec(line);
      if (!match) continue;
      if (rule === "home-path" && PLACEHOLDER_USERS.has(match[1].toLowerCase())) continue;
      findings.push({ path, line: index + 1, rule });
    }
  });
  return findings;
}

export function scanPath(path) {
  return FORBIDDEN_FILES.some((pattern) => pattern.test(path)) ? [{ path, line: 0, rule: "forbidden-file" }] : [];
}

function listFiles() {
  const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 64 << 20 });
  return [...new Set(out.split("\0").filter(Boolean))];
}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

function main() {
  const self = fileURLToPath(import.meta.url).replace(/\\/g, "/");
  const findings = [];
  let scanned = 0;
  for (const path of listFiles()) {
    findings.push(...scanPath(path));
    if (self.endsWith(`/${path}`)) continue;
    let buffer;
    try {
      buffer = readFileSync(path);
    } catch {
      continue; // deleted in the working tree
    }
    if (isBinary(buffer)) continue;
    scanned += 1;
    findings.push(...scanText(path, buffer.toString("utf8")));
  }
  for (const f of findings) {
    // Never print the matched value: it may be the secret.
    console.error(`${f.path}${f.line ? `:${f.line}` : ""}: ${f.rule}`);
  }
  console.log(`security-scan: ${scanned} files scanned, ${findings.length} findings`);
  process.exitCode = findings.length > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
