import { describe, expect, it, vi } from "vitest";
import {
  AndroidReleaseSchema,
  MANIFEST_URL,
  checkForUpdate,
  downloadAndInstall,
  isTrustedApkUrl,
  isUpdateAvailable,
  type AndroidRelease,
  type UpdaterDeps,
} from "./updater";

const SHA = "a".repeat(64);
const APK = "https://github.com/InM1nd/cortex/releases/download/v0.2.0/cortex-v0.2.0.apk";

function manifest(overrides: Record<string, unknown> = {}) {
  return { version: "0.2.0", versionCode: 2, apkUrl: APK, sha256: SHA.toUpperCase(), releaseNotes: "Новое", ...overrides };
}

function deps(overrides: Partial<UpdaterDeps> = {}) {
  const calls: string[] = [];
  const d: UpdaterDeps & { calls: string[] } = {
    calls,
    fetchJson: vi.fn(async (url: string) => (calls.push(`fetch:${url}`), manifest())),
    download: vi.fn(async (url: string, name: string) => (calls.push(`download:${url}:${name}`), `file:///cache/updates/${name}`)),
    sha256File: vi.fn(async () => SHA),
    deleteFile: vi.fn(async (uri: string) => void calls.push(`delete:${uri}`)),
    install: vi.fn(async (uri: string) => void calls.push(`install:${uri}`)),
    installed: () => ({ version: "0.1.0", versionCode: 1 }),
    ...overrides,
  };
  return d;
}

const release = (overrides: Record<string, unknown> = {}): AndroidRelease => AndroidReleaseSchema.parse(manifest(overrides));

describe("version comparison", () => {
  it("uses versionCode, falling back to semver", () => {
    expect(isUpdateAvailable(release(), { version: "0.1.0", versionCode: 1 })).toBe(true);
    expect(isUpdateAvailable(release(), { version: "0.2.0", versionCode: 2 })).toBe(false);
    expect(isUpdateAvailable(release(), { version: "9.9.9", versionCode: 3 })).toBe(false);
    expect(isUpdateAvailable(release(), { version: "0.1.9", versionCode: null })).toBe(true);
    expect(isUpdateAvailable(release(), { version: "0.2.0", versionCode: null })).toBe(false);
    expect(isUpdateAvailable(release(), { version: null, versionCode: null })).toBe(false);
  });
});

describe("apkUrl trust", () => {
  it.each([
    "https://evil.example.com/InM1nd/cortex/releases/download/v1/cortex.apk",
    "http://github.com/InM1nd/cortex/releases/download/v1/cortex.apk",
    "https://github.com.evil.com/InM1nd/cortex/releases/download/v1/cortex.apk",
    "https://github.com/attacker/cortex/releases/download/v1/cortex.apk",
    "https://github.com/InM1nd/cortex-fake/releases/download/v1/cortex.apk",
    "https://github.com/InM1nd/cortex/releases/download/../../../attacker/repo/releases/download/x.apk",
    "https://github.com/InM1nd/cortex/releases/download/%2e%2e/x.apk",
    "https://user:pw@github.com/InM1nd/cortex/releases/download/v1/cortex.apk",
    "https://github.com/InM1nd/cortex/releases/download/v1/cortex.apk?redirect=https://evil",
    "https://github.com/InM1nd/cortex/releases/download/v1/cortex.zip",
    "javascript:alert(1)",
  ])("rejects %s", (url) => {
    expect(isTrustedApkUrl(url)).toBe(false);
    expect(AndroidReleaseSchema.safeParse(manifest({ apkUrl: url })).success).toBe(false);
  });

  it("accepts this repo's release asset", () => {
    expect(isTrustedApkUrl(APK)).toBe(true);
  });

  it("refuses to download a non-GitHub-Releases URL even when handed an unvalidated release", async () => {
    const d = deps();
    const forged = { ...release(), apkUrl: "https://evil.example.com/cortex.apk" };
    await expect(downloadAndInstall(forged, d)).rejects.toThrow(/InM1nd\/cortex/);
    expect(d.download).not.toHaveBeenCalled();
    expect(d.install).not.toHaveBeenCalled();
  });
});

describe("checkForUpdate", () => {
  it("reports an available update from the validated manifest", async () => {
    const d = deps();
    const result = await checkForUpdate(d);
    expect(d.calls[0]).toBe(`fetch:${MANIFEST_URL}`);
    expect(result).toMatchObject({ status: "available", release: { version: "0.2.0", versionCode: 2, sha256: SHA } });
  });

  it("is up to date when versionCode is not newer", async () => {
    const result = await checkForUpdate(deps({ installed: () => ({ version: "0.2.0", versionCode: 2 }) }));
    expect(result.status).toBe("up-to-date");
  });

  it("rejects malformed manifests", async () => {
    for (const bad of [null, "x", manifest({ sha256: "zz" }), manifest({ versionCode: -1 }), manifest({ version: "latest" })]) {
      await expect(checkForUpdate(deps({ fetchJson: async () => bad })), JSON.stringify(bad)).rejects.toThrow(/android-latest/);
    }
  });
});

describe("downloadAndInstall", () => {
  it("downloads, verifies SHA-256 and triggers the installer", async () => {
    const d = deps();
    await downloadAndInstall(release(), d);
    expect(d.calls).toEqual([`download:${APK}:cortex-2.apk`, "install:file:///cache/updates/cortex-2.apk"]);
  });

  it("refuses to install and deletes the file when SHA-256 mismatches", async () => {
    const d = deps({ sha256File: async () => "b".repeat(64) });
    await expect(downloadAndInstall(release(), d)).rejects.toThrow(/Контрольная сумма/);
    expect(d.install).not.toHaveBeenCalled();
    expect(d.calls).toContain("delete:file:///cache/updates/cortex-2.apk");
  });

  it("does not install when hashing fails", async () => {
    const d = deps({ sha256File: async () => Promise.reject(new Error("io")) });
    await expect(downloadAndInstall(release(), d)).rejects.toThrow("io");
    expect(d.install).not.toHaveBeenCalled();
    expect(d.deleteFile).toHaveBeenCalled();
  });
});
