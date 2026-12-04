import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { applyReleaseSigning } = require("../../plugins/withReleaseSigning.js") as { applyReleaseSigning(gradle: string): string };
const { applyApkUpdater } = require("../../plugins/withApkUpdater.js") as {
  applyApkUpdater(manifest: { manifest: Record<string, unknown> }): { manifest: { "uses-permission"?: { $: Record<string, string> }[] } };
};

const TEMPLATE = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
        }
    }
}`;

describe("withReleaseSigning", () => {
  it("signs release builds from env vars only, keeps debug builds on the debug key, and is idempotent", () => {
    const out = applyReleaseSigning(TEMPLATE);
    expect(out).toContain('storeFile file(System.getenv("CORTEX_KEYSTORE_PATH"))');
    expect(out).toContain('signingConfig System.getenv("CORTEX_KEYSTORE_PATH") ? signingConfigs.release : signingConfigs.debug');
    expect(out.match(/debug \{\n            signingConfig signingConfigs\.debug/g)).toHaveLength(1);
    expect(out).not.toMatch(/storePassword\s+['"]/i);
    expect(applyReleaseSigning(out)).toBe(out);
  });

  it("fails loudly when the Gradle template changes shape", () => {
    expect(() => applyReleaseSigning("android {}")).toThrow(/signingConfigs/);
  });
});

describe("withApkUpdater", () => {
  it("adds REQUEST_INSTALL_PACKAGES once", () => {
    const manifest = applyApkUpdater(applyApkUpdater({ manifest: {} }));
    const names = (manifest.manifest["uses-permission"] ?? []).map((p) => p.$["android:name"]);
    expect(names).toEqual(["android.permission.REQUEST_INSTALL_PACKAGES"]);
  });
});
