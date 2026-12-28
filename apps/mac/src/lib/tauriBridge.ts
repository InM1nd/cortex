/**
 * Thin runtime bridge. Inside Tauri it calls Rust commands and plugins; in a plain browser
 * (`vite dev`) or Vitest every call degrades to a no-op or a web fallback, so the UI still runs.
 * Tauri modules are imported lazily, so nothing Tauri-specific loads outside the shell.
 */

export const CAPTURE_OPENED_EVENT = "cortex://capture-opened";
export const DEFAULT_SHORTCUT = "Alt+Shift+Space";

export function isTauri(): boolean {
  return typeof globalThis === "object" && "__TAURI_INTERNALS__" in globalThis;
}

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import("@tauri-apps/api/core");
  return core.invoke<T>(command, args);
}

export async function hideCaptureWindow(): Promise<void> {
  if (isTauri()) await invoke("hide_capture_window");
}

export async function showCaptureWindow(): Promise<void> {
  if (isTauri()) await invoke("show_capture_window");
}

export async function showMainWindow(): Promise<void> {
  if (isTauri()) await invoke("show_main_window");
}

/** Rust validates and registers; on failure the previous shortcut stays registered. */
export async function updateGlobalShortcut(shortcut: string): Promise<void> {
  if (isTauri()) await invoke("update_global_shortcut", { shortcut });
}

/** Subscribe to a Rust → webview event. Returns an unsubscribe function. */
export async function onTauriEvent(event: string, handler: () => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen(event, handler);
}

export const autostart = {
  async isEnabled(): Promise<boolean> {
    if (!isTauri()) return false;
    const plugin = await import("@tauri-apps/plugin-autostart");
    return plugin.isEnabled();
  },
  async set(enabled: boolean): Promise<void> {
    if (!isTauri()) return;
    const plugin = await import("@tauri-apps/plugin-autostart");
    if (enabled) await plugin.enable();
    else await plugin.disable();
  },
};

/** Native confirm sheet in Tauri (WKWebView has no `window.confirm`), browser confirm otherwise. */
export async function confirmAction(message: string, okLabel = "OK"): Promise<boolean> {
  if (!isTauri()) return typeof window !== "undefined" ? window.confirm(message) : true;
  const { ask } = await import("@tauri-apps/plugin-dialog");
  return ask(message, { title: "Cortex", kind: "warning", okLabel, cancelLabel: "Cancel" });
}

/** Minimal SQL surface the outbox needs; satisfied by `@tauri-apps/plugin-sql` Database. */
export interface SqlDatabase {
  execute(query: string, bindValues?: unknown[]): Promise<unknown>;
  select<T>(query: string, bindValues?: unknown[]): Promise<T>;
}

export async function loadSqlite(path: string): Promise<SqlDatabase> {
  const { default: Database } = await import("@tauri-apps/plugin-sql");
  return Database.load(path);
}

export const OUTBOX_CHANGED_EVENT = "cortex://outbox-changed";

/** Broadcast to every window (the main window owns the outbox flush). */
export async function emitTauriEvent(event: string): Promise<void> {
  if (!isTauri()) return;
  const { emit } = await import("@tauri-apps/api/event");
  await emit(event);
}
