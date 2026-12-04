import { DEFAULT_SHORTCUT } from "./tauriBridge.ts";
import { defaultStore, type KeyValueStore } from "./storage.ts";

const KEY = "cortex.shortcut";

export function lastShortcut(store: KeyValueStore = defaultStore()): string | null {
  return store.getItem(KEY);
}

export function currentShortcut(store: KeyValueStore = defaultStore()): string {
  return lastShortcut(store) ?? DEFAULT_SHORTCUT;
}

export function saveShortcut(shortcut: string, store: KeyValueStore = defaultStore()): void {
  store.setItem(KEY, shortcut);
}

const CODE_KEYS: Record<string, string> = { Space: "Space", Enter: "Enter", Tab: "Tab", Backquote: "`", Minus: "-", Equal: "=", Comma: ",", Period: ".", Slash: "/" };

/**
 * Accelerator string for tauri-plugin-global-shortcut from a keydown, e.g. `Alt+Shift+Space`.
 * Uses `event.code` so ⌥ combinations (which change `event.key` on macOS) still read as letters.
 * Null until a non-modifier key is pressed with at least one modifier.
 */
export function acceleratorFromEvent(event: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): string | null {
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.code)) key = event.code;
  else key = CODE_KEYS[event.code];
  if (!key) return null;
  const modifiers = [event.metaKey && "Command", event.ctrlKey && "Control", event.altKey && "Alt", event.shiftKey && "Shift"].filter(
    (m): m is string => typeof m === "string",
  );
  if (modifiers.length === 0) return null;
  return [...modifiers, key].join("+");
}

/** `Alt+Shift+Space` → `⌥⇧Space` for display. */
export function prettyShortcut(accelerator: string): string {
  const symbols: Record<string, string> = { Command: "⌘", CommandOrControl: "⌘", Cmd: "⌘", Super: "⌘", Control: "⌃", Ctrl: "⌃", Alt: "⌥", Option: "⌥", Shift: "⇧" };
  return accelerator
    .split("+")
    .map((part) => symbols[part] ?? part)
    .join("");
}
