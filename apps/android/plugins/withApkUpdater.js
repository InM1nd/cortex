// Expo config plugin: lets the in-app updater hand a downloaded, SHA-256-verified APK to Android's
// package installer. Adds REQUEST_INSTALL_PACKAGES. The APK is shared through expo-file-system's
// FileProvider (`${applicationId}.FileSystemFileProvider`, exported=false, grantUriPermissions,
// cache-path "."), so the installer gets a one-off read grant on a content:// URI and no file://
// URI or world-readable file is ever exposed.
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const INSTALL_PERMISSION = "android.permission.REQUEST_INSTALL_PACKAGES";

function applyApkUpdater(manifest) {
  AndroidConfig.Permissions.ensurePermissions(manifest, [INSTALL_PERMISSION]);
  return manifest;
}

module.exports = function withApkUpdater(config) {
  return withAndroidManifest(config, (mod) => {
    mod.modResults = applyApkUpdater(mod.modResults);
    return mod;
  });
};
module.exports.applyApkUpdater = applyApkUpdater;
