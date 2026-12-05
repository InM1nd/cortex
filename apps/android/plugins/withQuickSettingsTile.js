// Expo config plugin: Quick Settings tile "Cortex: Voice" that opens cortex://capture?mode=voice.
// Also writes the vector drawables used by the tile and the launcher shortcuts (expo-quick-actions
// resolves `icon: "ic_cortex_mic"` to res/drawable/ic_cortex_mic.xml).
const fs = require("node:fs");
const path = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const SERVICE = "CortexQuickTileService";
const DEEP_LINK = "cortex://capture?mode=voice";

const MIC_PATH =
  "M12,14c1.66,0 3,-1.34 3,-3V5c0,-1.66 -1.34,-3 -3,-3S9,3.34 9,5v6c0,1.66 1.34,3 3,3zM17.3,11c0,3 -2.54,5.1 -5.3,5.1S6.7,14 6.7,11H5c0,3.41 2.72,6.23 6,6.72V21h2v-3.28c3.28,-0.48 6,-3.3 6,-6.72h-1.7z";
const TEXT_PATH =
  "M3,17.25V21h3.75L17.81,9.94l-3.75,-3.75L3,17.25zM20.71,7.04c0.39,-0.39 0.39,-1.02 0,-1.41l-2.34,-2.34c-0.39,-0.39 -1.02,-0.39 -1.41,0l-1.83,1.83 3.75,3.75 1.83,-1.83z";

// Tile icons must be single-colour (the system tints them).
const tileIcon = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
  <path android:fillColor="#FFFFFFFF" android:pathData="${MIC_PATH}"/>
</vector>
`;

// Launcher shortcut icons: light glyph on a dark disc, matching the app theme.
const shortcutIcon = (glyph) => `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="48dp" android:height="48dp" android:viewportWidth="48" android:viewportHeight="48">
  <path android:fillColor="#FF0B0D10" android:pathData="M24,0a24,24 0,1 1,0 48a24,24 0,1 1,0 -48z"/>
  <group android:translateX="12" android:translateY="12">
    <path android:fillColor="#FF7CC4FF" android:pathData="${glyph}"/>
  </group>
</vector>
`;

const kotlinSource = (pkg) => `package ${pkg}

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** Quick Settings tile: one tap from the notification shade to a voice capture. */
class ${SERVICE} : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.apply {
      state = Tile.STATE_INACTIVE
      label = "Cortex"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) subtitle = "Voice"
      updateTile()
    }
  }

  override fun onClick() {
    super.onClick()
    if (isLocked) unlockAndRun { launchCapture() } else launchCapture()
  }

  @SuppressLint("StartActivityAndCollapseDeprecated")
  private fun launchCapture() {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("${DEEP_LINK}")).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      // Android 14+: the Intent overload throws; a PendingIntent is required.
      val pending = PendingIntent.getActivity(
        this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )
      startActivityAndCollapse(pending)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(intent)
    }
  }
}
`;

function withTileManifest(config) {
  return withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    const name = `${config.android.package}.${SERVICE}`;
    app.service = (app.service ?? []).filter((service) => service.$["android:name"] !== name);
    app.service.push({
      $: {
        "android:name": name,
        "android:exported": "true",
        "android:label": "Cortex: Voice",
        "android:icon": "@drawable/ic_cortex_tile",
        "android:permission": "android.permission.BIND_QUICK_SETTINGS_TILE",
      },
      "intent-filter": [{ action: [{ $: { "android:name": "android.service.quicksettings.action.QS_TILE" } }] }],
    });
    return mod;
  });
}

function withTileSources(config) {
  return withDangerousMod(config, [
    "android",
    async (mod) => {
      const pkg = config.android.package;
      const main = path.join(mod.modRequest.platformProjectRoot, "app", "src", "main");
      const javaDir = path.join(main, "java", ...pkg.split("."));
      const drawableDir = path.join(main, "res", "drawable");
      fs.mkdirSync(javaDir, { recursive: true });
      fs.mkdirSync(drawableDir, { recursive: true });
      fs.writeFileSync(path.join(javaDir, `${SERVICE}.kt`), kotlinSource(pkg));
      fs.writeFileSync(path.join(drawableDir, "ic_cortex_tile.xml"), tileIcon);
      fs.writeFileSync(path.join(drawableDir, "ic_cortex_mic.xml"), shortcutIcon(MIC_PATH));
      fs.writeFileSync(path.join(drawableDir, "ic_cortex_text.xml"), shortcutIcon(TEXT_PATH));
      return mod;
    },
  ]);
}

module.exports = function withQuickSettingsTile(config) {
  if (!config.android?.package) throw new Error("withQuickSettingsTile: set expo.android.package");
  return withTileSources(withTileManifest(config));
};
