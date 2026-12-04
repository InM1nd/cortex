# Releasing Cortex

A tag `vX.Y.Z` (or **Actions → Release → Run workflow** with a tag) runs
[`.github/workflows/release.yml`](../.github/workflows/release.yml):

1. **verify**: validates the tag, runs `pnpm security:scan`, typecheck, tests and the Deno checks.
2. **create-release**: creates a draft GitHub Release for the tag.
3. **release-mac** (`macos-latest`, Apple Silicon): `scripts/set-release-version.mjs` stamps the
   version, then `tauri-apps/tauri-action` builds `Cortex.app`, the `.dmg`, the updater bundle
   `Cortex.app.tar.gz` with its `.sig`, and `latest.json`, and uploads them to the draft.
4. **release-android** (`ubuntu-latest`, JDK 21): `expo prebuild` + `./gradlew assembleRelease`,
   then uploads `cortex-vX.Y.Z.apk` and `android-latest.json` (`version`, `versionCode`, `apkUrl`,
   `sha256`, `releaseNotes`).
5. **publish**: publishes the release and marks it latest. Both apps read
   `https://github.com/InM1nd/cortex/releases/latest/download/…`, which only resolves for a
   published, non-prerelease release.

```sh
git tag v0.2.0 && git push origin v0.2.0
```

Version numbers come from the tag. Android `versionCode` = `major·1,000,000 + minor·1,000 + patch`.

## GitHub Actions secrets

Set these under **Settings → Secrets and variables → Actions**. Never commit them or paste them into
issues or logs.

| Secret | Required | What it is |
| --- | --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | yes (Mac) | Contents of the minisign private key from `tauri signer generate`. Signs `Cortex.app.tar.gz`; the app verifies it with `plugins.updater.pubkey` in `apps/mac/src-tauri/tauri.conf.json`. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | if the key has one | Password of that key. |
| `ANDROID_KEYSTORE_BASE64` | yes, for updates | `base64 -w0 release.keystore`. Without it the APK is debug-signed, and Android refuses to install it over an earlier release. |
| `ANDROID_KEYSTORE_PASSWORD` | with the keystore | Keystore password. |
| `ANDROID_KEY_ALIAS` | with the keystore | Key alias in the keystore. |
| `ANDROID_KEY_PASSWORD` | optional | Key password; defaults to the keystore password. |

`GITHUB_TOKEN` is provided by Actions. The workflows ask for `contents: write` only in the jobs
that upload to the release.

### Mac updater key

```sh
mkdir -p ~/.config/cortex && chmod 700 ~/.config/cortex
pnpm --filter @cortex/mac exec tauri signer generate --ci -w ~/.config/cortex/tauri-updater.key
chmod 600 ~/.config/cortex/tauri-updater.key*
```

- Keep `tauri-updater.key` **outside the repository**. Store it in `TAURI_SIGNING_PRIVATE_KEY`
  (`gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.config/cortex/tauri-updater.key`) and in your
  password manager.
- Put the contents of `tauri-updater.key.pub` in `plugins.updater.pubkey`. The public key is safe
  to publish.
- If you lose the private key, installed apps cannot verify new updates. Generate a new pair,
  ship the new public key, and users install that build by hand once.

### Android release keystore

```sh
keytool -genkeypair -v -keystore cortex-release.keystore -alias cortex \
  -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 cortex-release.keystore | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD
gh secret set ANDROID_KEY_ALIAS --body cortex
```

Keep the keystore outside the repo (`.gitignore` excludes `*.keystore` / `*.jks`). Losing it means
users must uninstall before installing a newly signed build.

Local release build with the same key:

```sh
export CORTEX_KEYSTORE_PATH=/path/to/cortex-release.keystore CORTEX_KEYSTORE_PASSWORD=… CORTEX_KEY_ALIAS=cortex
cd apps/android && pnpm prebuild --clean && (cd android && ./gradlew assembleRelease)
```

Without `CORTEX_KEYSTORE_PATH`, `plugins/withReleaseSigning.js` falls back to the debug keystore.

## How updates are verified

- **Mac:** `tauri-plugin-updater` downloads `latest.json`, then the `.app.tar.gz`, and checks its
  Ed25519 (minisign) signature against the bundled public key before it installs. A bad signature
  aborts the update. **Settings → Обновления** shows the version and notes; «Обновить и
  перезапустить» installs it and relaunches. A silent check also runs at startup.
- **Android:** the app fetches `android-latest.json` and validates it with Zod. It accepts only an
  `apkUrl` under `https://github.com/InM1nd/cortex/releases/download/`, and only a `versionCode`
  above the installed one. It downloads the APK into the app cache and compares its SHA-256 with
  the manifest; on a mismatch it deletes the file and stops. Only then does it hand a FileProvider
  `content://` URI to the system installer. Android also checks that the APK carries the same
  signing certificate as the installed app.

The Mac build is not Apple-notarized. On first launch, right-click → Open (or
`xattr -dr com.apple.quarantine /Applications/Cortex.app`). Updater signatures are independent
of Apple code signing.
