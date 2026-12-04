#!/usr/bin/env node
// Stamps a release version into the Mac and Android app configs (CI runs it from the tag).
//   node scripts/set-release-version.mjs v1.2.3
// Android versionCode = major·1,000,000 + minor·1,000 + patch, so every release is strictly greater.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function parseReleaseTag(tag) {
  const match = /^v?(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tag ?? "");
  if (!match) throw new Error(`expected a tag like v1.2.3, got ${JSON.stringify(tag)}`);
  const [major, minor, patch] = match.slice(1).map(Number);
  return { version: `${major}.${minor}.${patch}`, versionCode: major * 1_000_000 + minor * 1_000 + patch };
}

function updateJson(path, update) {
  const data = JSON.parse(readFileSync(path, "utf8"));
  update(data);
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { version, versionCode } = parseReleaseTag(process.argv[2]);
  updateJson("apps/mac/src-tauri/tauri.conf.json", (d) => (d.version = version));
  updateJson("apps/mac/package.json", (d) => (d.version = version));
  updateJson("apps/android/package.json", (d) => (d.version = version));
  updateJson("apps/android/app.json", (d) => {
    d.expo.version = version;
    d.expo.android.versionCode = versionCode;
  });
  console.log(`version=${version}`);
  console.log(`versionCode=${versionCode}`);
}
