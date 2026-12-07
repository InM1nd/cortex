import * as Application from "expo-application";
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { getContentUriAsync } from "expo-file-system/legacy";
import * as IntentLauncher from "expo-intent-launcher";
import { APK_MIME, type UpdaterDeps } from "./updater";

const FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_MANIFEST_BYTES = 64 * 1024;

function updatesDir(): Directory {
  const dir = new Directory(Paths.cache, "updates");
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const nativeUpdaterDeps: UpdaterDeps = {
  async fetchJson(url) {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`GitHub responded with ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_MANIFEST_BYTES) throw new Error("android-latest.json is too large");
    return JSON.parse(text) as unknown;
  },
  async download(url, filename) {
    const target = new File(updatesDir(), filename);
    if (target.exists) target.delete();
    const file = await File.downloadFileAsync(url, target, { idempotent: true });
    return file.uri;
  },
  async sha256File(uri) {
    // shortcut: hashes the whole APK in memory (~50 MB); stream it if APKs grow much larger.
    return toHex(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, await new File(uri).bytes()));
  },
  async deleteFile(uri) {
    const file = new File(uri);
    if (file.exists) file.delete();
  },
  async install(uri) {
    const contentUri = await getContentUriAsync(uri);
    await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
      data: contentUri,
      type: APK_MIME,
      flags: FLAG_GRANT_READ_URI_PERMISSION,
    });
  },
  installed() {
    const code = Number.parseInt(Application.nativeBuildVersion ?? "", 10);
    return { version: Application.nativeApplicationVersion, versionCode: Number.isFinite(code) ? code : null };
  },
};
