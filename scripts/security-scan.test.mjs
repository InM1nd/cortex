import assert from "node:assert/strict";
import { test } from "node:test";
import { scanPath, scanText } from "./security-scan.mjs";

const rules = (text) => scanText("f", text).map((f) => f.rule);
const join = (...parts) => parts.join("");

test("flags secrets, personal hosts and paths", () => {
  assert.deepEqual(rules(join("-----BEGIN OPENSSH ", "PRIVATE KEY-----")), ["private-key"]);
  assert.deepEqual(rules(join("key = sk-", "ant-api03-", "A".repeat(40))), ["anthropic-key"]);
  assert.deepEqual(rules(join("AIza", "B".repeat(35))), ["google-api-key"]);
  assert.deepEqual(rules(join("ghp_", "c".repeat(36))), ["github-token"]);
  assert.deepEqual(rules(join("eyJ", "a".repeat(20), ".eyJ", "b".repeat(20), ".", "c".repeat(30))), ["jwt"]);
  assert.deepEqual(rules(join("https://box.tail", "1a2b3c", ".ts.net:8443")), ["tailscale-host"]);
  assert.deepEqual(rules(join("/home/", "alice/code")), ["home-path"]);
  assert.deepEqual(rules(join("/Users/", "bob/x")), ["home-path"]);
  assert.deepEqual(rules(join("bob", "@gmail.com")), ["personal-email"]);
});

test("ignores placeholders, examples and explicitly allowed fixtures", () => {
  assert.deepEqual(rules("https://cortex.example.ts.net:8443"), []);
  assert.deepEqual(rules("/home/user/.config and /Users/runner/work"), []);
  assert.deepEqual(rules("alice@example.com"), []);
  assert.deepEqual(rules("sk-proj-short"), []);
  assert.deepEqual(rules(join("const k = 'sk-", "ant-", "A".repeat(40), "'; // security-scan: allow")), []);
});

test("forbids secret-bearing files", () => {
  for (const path of [".env", "apps/mac/.env.local", "release.keystore", "a/b.jks", "key.pem", "x/id_ed25519", "tauri-updater.key"]) {
    assert.equal(scanPath(path).length, 1, path);
  }
  for (const path of [".env.example", "apps/android/.env.example", "src/keys.ts", "README.md"]) {
    assert.equal(scanPath(path).length, 0, path);
  }
});
