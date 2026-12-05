import { compareVersions } from "@cortex/core";
import { z } from "zod";

/**
 * Self-update from GitHub Releases (the app is sideloaded, not on Play). The release workflow
 * publishes `android-latest.json` next to the signed APK; the app downloads only from this repo's
 * release assets and installs only an APK whose SHA-256 matches the manifest.
 */
export const MANIFEST_URL = "https://github.com/InM1nd/cortex/releases/latest/download/android-latest.json";
export const APK_URL_PREFIX = "https://github.com/InM1nd/cortex/releases/download/";
export const APK_MIME = "application/vnd.android.package-archive";

/** Exact release-asset URL of this repo: no other host, owner, path traversal, credentials or query. */
export function isTrustedApkUrl(url: string): boolean {
  if (!url.startsWith(APK_URL_PREFIX)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.host === "github.com" &&
    !parsed.username &&
    !parsed.password &&
    !parsed.search &&
    !parsed.hash &&
    parsed.href === url &&
    parsed.pathname.startsWith("/InM1nd/cortex/releases/download/") &&
    !parsed.pathname.split("/").some((segment) => segment === ".." || segment === ".") &&
    parsed.pathname.endsWith(".apk")
  );
}

export const AndroidReleaseSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  versionCode: z.number().int().positive().max(2_100_000_000),
  apkUrl: z.string().refine(isTrustedApkUrl, "apkUrl must be a release asset of InM1nd/cortex"),
  sha256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .transform((hex) => hex.toLowerCase()),
  releaseNotes: z.string().max(20_000).default(""),
});
export type AndroidRelease = z.infer<typeof AndroidReleaseSchema>;

export interface InstalledApp {
  version: string | null;
  versionCode: number | null;
}

/** versionCode decides (it is what Android compares); semver only when the build has no code. */
export function isUpdateAvailable(release: AndroidRelease, installed: InstalledApp): boolean {
  if (installed.versionCode !== null && Number.isFinite(installed.versionCode)) return release.versionCode > installed.versionCode;
  return installed.version !== null && compareVersions(release.version, installed.version) === 1;
}

export class UpdateError extends Error {
  override name = "UpdateError";
}

export interface UpdaterDeps {
  fetchJson(url: string): Promise<unknown>;
  /** Downloads into the app cache and returns the local file URI. */
  download(url: string, filename: string): Promise<string>;
  sha256File(uri: string): Promise<string>;
  deleteFile(uri: string): Promise<void>;
  /** Hands the file to the system package installer (ACTION_VIEW + FileProvider content URI). */
  install(uri: string): Promise<void>;
  installed(): InstalledApp;
}

export type UpdateCheck = { status: "up-to-date"; installed: InstalledApp } | { status: "available"; release: AndroidRelease; installed: InstalledApp };

export async function checkForUpdate(deps: UpdaterDeps): Promise<UpdateCheck> {
  const parsed = AndroidReleaseSchema.safeParse(await deps.fetchJson(MANIFEST_URL));
  if (!parsed.success) throw new UpdateError("Invalid android-latest.json");
  const installed = deps.installed();
  return isUpdateAvailable(parsed.data, installed)
    ? { status: "available", release: parsed.data, installed }
    : { status: "up-to-date", installed };
}

/** Downloads, verifies SHA-256 and only then launches the installer; a mismatch deletes the file. */
export async function downloadAndInstall(release: AndroidRelease, deps: UpdaterDeps): Promise<void> {
  // Re-checked here: callers may hold a release object that never went through the schema.
  if (!isTrustedApkUrl(release.apkUrl)) throw new UpdateError("APK is not from InM1nd/cortex releases; installation cancelled");
  if (!/^[0-9a-f]{64}$/.test(release.sha256)) throw new UpdateError("The manifest has no valid SHA-256");
  const uri = await deps.download(release.apkUrl, `cortex-${release.versionCode}.apk`);
  let actual: string;
  try {
    actual = (await deps.sha256File(uri)).toLowerCase();
  } catch (error) {
    await deps.deleteFile(uri).catch(() => undefined);
    throw error;
  }
  if (actual !== release.sha256) {
    await deps.deleteFile(uri).catch(() => undefined);
    throw new UpdateError("APK checksum mismatch; the file was deleted and installation cancelled");
  }
  await deps.install(uri);
}
