/// Every command in `generate_handler!`. Listing them here makes Tauri refuse a command to any window whose
/// capability does not grant it (`allow-<command>`); unlisted, both windows could read the vault key.
const COMMANDS: &[&str] = &[
    "copy_secret",
    "hide_capture_window",
    "show_capture_window",
    "show_main_window",
    "update_global_shortcut",
    "vault_key_create",
    "vault_key_read",
];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("tauri build script failed");
}
