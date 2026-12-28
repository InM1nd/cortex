//! Cortex menu bar shell: tray, global capture hotkey, spotlight capture window, and a main
//! window that hides to the tray instead of quitting.

#[cfg(target_os = "macos")]
mod clipboard;
mod vault_key;

use std::sync::Mutex;

use tauri::{
    image::Image,
    ipc::Response,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Runtime, State, WindowEvent, Wry,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const DEFAULT_SHORTCUT: &str = "Alt+Shift+Space";
const CAPTURE_OPENED_EVENT: &str = "cortex://capture-opened";
const MAIN: &str = "main";
const CAPTURE: &str = "capture";
/// Passed by the login item so a launch at login stays in the menu bar.
const AUTOSTART_ARG: &str = "--autostart";

/// Accelerator currently registered with the OS.
struct CurrentShortcut(Mutex<String>);
/// Tray entry whose label shows the current hotkey.
struct CaptureMenuItem(MenuItem<Wry>);

/// `Alt+Shift+Space` → `⌥⇧Space` for the tray label.
fn pretty_shortcut(accelerator: &str) -> String {
    accelerator
        .split('+')
        .map(|part| match part.to_ascii_uppercase().as_str() {
            "ALT" | "OPTION" => "⌥".to_string(),
            "SHIFT" => "⇧".to_string(),
            "CONTROL" | "CTRL" => "⌃".to_string(),
            "COMMAND" | "CMD" | "SUPER" | "COMMANDORCONTROL" | "CMDORCTRL" => "⌘".to_string(),
            _ => part.to_string(),
        })
        .collect()
}

fn capture_label(accelerator: &str) -> String {
    format!("Quick Capture ({})", pretty_shortcut(accelerator))
}

fn show_main(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn hide_capture(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(CAPTURE) {
        let _ = window.hide();
    }
    // Hand focus back to the app the user was typing in, unless the workspace is open.
    #[cfg(target_os = "macos")]
    {
        let main_visible = app
            .get_webview_window(MAIN)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if !main_visible {
            let _ = app.hide();
        }
    }
}

/// Hotkey/tray action: show + focus the spotlight, or hide it when it already has focus.
fn toggle_capture(app: &AppHandle) {
    let Some(window) = app.get_webview_window(CAPTURE) else {
        return;
    };
    let visible = window.is_visible().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);
    if visible && focused {
        hide_capture(app);
        return;
    }
    #[cfg(target_os = "macos")]
    let _ = app.show();
    let _ = window.center();
    let _ = window.show();
    let _ = window.set_focus();
    let _ = app.emit_to(CAPTURE, CAPTURE_OPENED_EVENT, ());
}

#[tauri::command]
fn hide_capture_window(app: AppHandle) {
    hide_capture(&app);
}

/// In-app "Quick Capture" (⌘⇧N): always shows the spotlight, never toggles it away.
#[tauri::command]
fn show_capture_window(app: AppHandle) {
    let Some(window) = app.get_webview_window(CAPTURE) else {
        return;
    };
    let _ = window.center();
    let _ = window.show();
    let _ = window.set_focus();
    let _ = app.emit_to(CAPTURE, CAPTURE_OPENED_EVENT, ());
}

#[tauri::command]
fn show_main_window(app: AppHandle) {
    show_main(&app);
}

/// Swap the registered hotkey. On failure the previous one is registered again.
#[tauri::command]
fn update_global_shortcut(
    app: AppHandle,
    current: State<'_, CurrentShortcut>,
    menu_item: State<'_, CaptureMenuItem>,
    shortcut: String,
) -> Result<(), String> {
    let next: Shortcut = shortcut
        .parse()
        .map_err(|e| format!("invalid shortcut \"{shortcut}\": {e}"))?;
    let mut registered = current.0.lock().map_err(|e| e.to_string())?;
    let previous: Option<Shortcut> = registered.parse().ok();
    if previous == Some(next) {
        return Ok(());
    }
    let manager = app.global_shortcut();
    if let Some(previous) = previous {
        let _ = manager.unregister(previous);
    }
    if let Err(error) = manager.register(next) {
        if let Some(previous) = previous {
            let _ = manager.register(previous);
        }
        return Err(error.to_string());
    }
    *registered = shortcut;
    let _ = menu_item.0.set_text(capture_label(&registered));
    Ok(())
}

/// Runs `action` for the signed-in user's vault key item, off the main thread: macOS may be asking for a password.
async fn with_vault_key<T: Send + 'static>(
    app: AppHandle,
    user_id: String,
    action: impl FnOnce(&str) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let account = vault_key::account(&home, &user_id)?;
    tauri::async_runtime::spawn_blocking(move || action(&account))
        .await
        .map_err(|e| e.to_string())?
}

/// The raw key of this Mac, or an empty body when it has none. Main window only (capabilities/main.json).
#[tauri::command]
async fn vault_key_read(app: AppHandle, user_id: String) -> Result<Response, String> {
    let key = with_vault_key(app, user_id, |account| {
        vault_key::read(&vault_key::run_security, account)
    })
    .await?;
    Ok(Response::new(key.unwrap_or_default()))
}

/// Stores the key after unlocking with the recovery code; refuses when this Mac holds another one.
#[tauri::command]
async fn vault_key_create(app: AppHandle, user_id: String, key: Vec<u8>) -> Result<(), String> {
    with_vault_key(app, user_id, move |account| {
        vault_key::create(&vault_key::run_security, account, &key)
    })
    .await
}

/// Puts a secret on the clipboard for a minute. Not async, so it runs on the main thread, as AppKit wants.
#[cfg(target_os = "macos")]
#[tauri::command]
fn copy_secret(app: AppHandle, text: String) -> Result<(), String> {
    if text.len() > clipboard::MAX_BYTES {
        return Err("the value is too large to copy".into());
    }
    let change = clipboard::copy(&text)?;
    std::thread::spawn(move || {
        std::thread::sleep(clipboard::KEEP);
        let _ = app.run_on_main_thread(move || clipboard::clear(change));
    });
    Ok(())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn copy_secret(_text: String) -> Result<(), String> {
    Err("copying secrets works only on macOS".into())
}

fn build_tray(app: &AppHandle) -> tauri::Result<MenuItem<Wry>> {
    let capture = MenuItem::with_id(
        app,
        "capture",
        capture_label(DEFAULT_SHORTCUT),
        true,
        None::<&str>,
    )?;
    let open = MenuItem::with_id(app, "open", "Open Cortex", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Cortex", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&capture, &open, &separator, &quit])?;

    // Monochrome template image: macOS tints it for light/dark menu bars.
    let icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id("cortex")
        .icon(icon)
        .icon_as_template(true)
        .tooltip("Cortex")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "capture" => toggle_capture(app),
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(capture)
}

/// Expanded once: on macOS the macro also defines a symbol, which must stay unique.
fn context<R: Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_capture(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        // Opens http(s) links/attachments in the browser; URL scope lives in capabilities/main.json.
        .plugin(tauri_plugin_opener::init())
        // Signed (Ed25519/minisign) updates from GitHub Releases; `process` relaunches after install.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let handle = app.handle();
            let capture_item = build_tray(handle)?;
            app.manage(CaptureMenuItem(capture_item));

            let registered = match app.global_shortcut().register(DEFAULT_SHORTCUT) {
                Ok(()) => DEFAULT_SHORTCUT.to_string(),
                Err(error) => {
                    eprintln!("cortex: cannot register {DEFAULT_SHORTCUT}: {error}");
                    String::new()
                }
            };
            app.manage(CurrentShortcut(Mutex::new(registered)));

            // Both windows start hidden; a login-item launch stays in the menu bar.
            if !std::env::args().any(|arg| arg == AUTOSTART_ARG) {
                show_main(handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Closing never quits: the app stays resident in the menu bar ("Quit Cortex" quits).
                api.prevent_close();
                if window.label() == CAPTURE {
                    hide_capture(window.app_handle());
                } else {
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            copy_secret,
            hide_capture_window,
            show_capture_window,
            show_main_window,
            update_global_shortcut,
            vault_key_create,
            vault_key_read
        ])
        .build(context())
        .expect("error while building Cortex");

    app.run(on_run_event);
}

/// Dock icon click with every window hidden brings the workspace back; quitting takes a copied secret along.
#[cfg(target_os = "macos")]
fn on_run_event(app: &AppHandle, event: tauri::RunEvent) {
    match event {
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => show_main(app),
        tauri::RunEvent::Exit => clipboard::clear_latest(),
        _ => {}
    }
}

#[cfg(not(target_os = "macos"))]
fn on_run_event(_app: &AppHandle, _event: tauri::RunEvent) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pretty_shortcut_uses_mac_symbols() {
        assert_eq!(pretty_shortcut("Alt+Shift+Space"), "⌥⇧Space");
        assert_eq!(pretty_shortcut("Command+Control+K"), "⌘⌃K");
    }

    #[test]
    fn default_shortcut_parses() {
        assert!(DEFAULT_SHORTCUT.parse::<Shortcut>().is_ok());
        assert!("Alt+Shift+Nope".parse::<Shortcut>().is_err());
    }

    /// Runs the real access list (build.rs + capabilities) with a stand-in for the commands themselves.
    #[test]
    fn each_window_reaches_only_its_commands() {
        use tauri::{
            ipc::{CallbackFn, InvokeBody},
            test::{get_ipc_response, mock_builder, INVOKE_KEY},
            webview::InvokeRequest,
        };
        let app = mock_builder()
            .invoke_handler(|invoke| {
                invoke.resolver.resolve("reached");
                true
            })
            .build(context())
            .unwrap();
        // The mock runtime does not open the configured windows by itself.
        let open = |label| {
            tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .unwrap()
        };
        let windows = [open(MAIN), open(CAPTURE)];
        let reaches = |window: &tauri::WebviewWindow<_>, command: &str| {
            let request = InvokeRequest {
                cmd: command.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: InvokeBody::default(),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            };
            get_ipc_response(window, request).is_ok()
        };
        for (command, main, capture) in [
            ("copy_secret", true, false),
            ("vault_key_create", true, false),
            ("vault_key_read", true, false),
            ("show_capture_window", true, false),
            ("update_global_shortcut", true, false),
            ("hide_capture_window", false, true),
            ("show_main_window", false, true),
            ("not_listed_in_build_rs", false, false),
        ] {
            assert_eq!(reaches(&windows[0], command), main, "{MAIN}: {command}");
            assert_eq!(
                reaches(&windows[1], command),
                capture,
                "{CAPTURE}: {command}"
            );
        }
    }
}
