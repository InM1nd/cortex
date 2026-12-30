# @cortex/android

Expo SDK 58 / React Native 0.88 app: capture (dictation into the text field, voice notes, text, files), Review triage, Notes, note detail with
"Add to board" promotion to Tandem, settings. Offline-first: captures queue in SQLite (`outbox_captures`)
and sync with idempotent `client_id` upserts; recent notes and projects are cached for offline reading.

## Entry points

| Entry | Opens |
| --- | --- |
| App icon, `cortex://` | Notes; closing Capture after a cold start also lands here |
| Home-screen widget "Cortex" (4x1) | `cortex://capture?mode=voice` / `cortex://capture?mode=text` |
| Quick Settings tile "Cortex: Voice" | `cortex://capture?mode=voice` (`plugins/withQuickSettingsTile.js`) |
| Launcher long-press shortcuts | "Voice note", "Quick note" (`expo-quick-actions`) |
| Share sheet | text, URLs, images, PDFs and other files (`expo-share-intent`) |
| Deep links | `cortex://feed`, `cortex://projects`, `cortex://inbox` (Review), `cortex://settings`, `cortex://note/<uuid>` |

## Develop

```sh
cp .env.example .env          # set EXPO_PUBLIC_SUPABASE_ANON_KEY (URL/key are also editable in the app)
pnpm typecheck && pnpm test   # Vitest runs the pure logic in Node
pnpm prebuild --clean         # generates ./android (gitignored, never commit it)
```

## Browser preview

The real screens run in a browser through `react-native-web`, inside a 390×844 phone frame
with a dev bar (network scenarios, Login / 4×1 widget views, reset). Native-only modules have
`.web.ts(x)` shims (`src/lib/*.web.ts`); the demo backend lives in `src/dev/` and is never
bundled into Android builds.

```sh
pnpm web                      # Metro dev server, opens http://localhost:8081
pnpm build:web                # static export to ./dist (gitignored)
pnpm serve:web                # serve ./dist on 0.0.0.0:8081 (SPA fallback, any route reloads)
```

Demo data is in memory by default; add `?live=1` to sign in to a real Supabase server instead.
The export inlines `EXPO_PUBLIC_*` values from `.env`, so do not publish `dist/` built with private values.

## Build an installable APK (local)

Needs JDK 17+ (21 recommended) and the Android SDK (platform 37, build-tools 37.0.0, NDK 27.1.12297006).

```sh
export JAVA_HOME=~/.local/jdk-21 PATH=~/.local/jdk-21/bin:$PATH   # user-space JDK, no sudo
export ANDROID_HOME=~/Android/Sdk
pnpm prebuild --clean
cd android && ./gradlew assembleRelease
# -> android/app/build/outputs/apk/release/app-release.apk (signed with the debug key; fine for sideloading)
adb install -r app/build/outputs/apk/release/app-release.apk
```

`assembleDebug` builds an APK that loads JS from Metro (`pnpm start`), so use `assembleRelease` for a
standalone install. Without a JDK, `eas build -p android --profile preview` builds in the cloud.
