import type { UpdaterDeps } from "./updater";

/** Browser preview: reports a fixed installed build; APK install is Android-only. */
export const nativeUpdaterDeps: UpdaterDeps = {
  async fetchJson(url) {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`GitHub responded with ${response.status}`);
    return (await response.json()) as unknown;
  },
  async download() {
    throw new Error("Installing an APK is only possible on Android");
  },
  async sha256File() {
    throw new Error("Installing an APK is only possible on Android");
  },
  async deleteFile() {},
  async install() {
    throw new Error("Installing an APK is only possible on Android");
  },
  installed() {
    return { version: "0.1.0", versionCode: 1 };
  },
};
