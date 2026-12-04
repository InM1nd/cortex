// Expo config plugin: env-driven release signing. With CORTEX_KEYSTORE_PATH set (CI decodes the
// keystore from a GitHub secret), `assembleRelease` signs with it; otherwise it falls back to the
// debug keystore so local release builds still work. No secret ever lives in the repo.
const { withAppBuildGradle } = require("expo/config-plugins");

const MARKER = "// cortex: env release signing";

const RELEASE_CONFIG = `        ${MARKER}
        release {
            if (System.getenv("CORTEX_KEYSTORE_PATH")) {
                storeFile file(System.getenv("CORTEX_KEYSTORE_PATH"))
                storePassword System.getenv("CORTEX_KEYSTORE_PASSWORD")
                keyAlias System.getenv("CORTEX_KEY_ALIAS")
                keyPassword System.getenv("CORTEX_KEY_PASSWORD")
            }
        }
`;

const RELEASE_SIGNING = `signingConfig System.getenv("CORTEX_KEYSTORE_PATH") ? signingConfigs.release : signingConfigs.debug`;

function applyReleaseSigning(gradle) {
  if (gradle.includes(MARKER)) return gradle;
  const signingConfigs = /(signingConfigs\s*\{\s*\n)/;
  if (!signingConfigs.test(gradle)) throw new Error("withReleaseSigning: signingConfigs block not found in app/build.gradle");
  let out = gradle.replace(signingConfigs, `$1${RELEASE_CONFIG}`);
  // Only the release build type: its block is the one after `release {` inside buildTypes.
  const buildTypesRelease = /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/;
  if (!buildTypesRelease.test(out)) throw new Error("withReleaseSigning: release signingConfig not found in buildTypes");
  out = out.replace(buildTypesRelease, `$1${RELEASE_SIGNING}`);
  return out;
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy") throw new Error("withReleaseSigning: expected a Groovy build.gradle");
    mod.modResults.contents = applyReleaseSigning(mod.modResults.contents);
    return mod;
  });
};
module.exports.applyReleaseSigning = applyReleaseSigning;
