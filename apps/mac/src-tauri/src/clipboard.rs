//! Copies a secret and takes it off the clipboard again. In Rust, because a webview may only touch the clipboard
//! right after a click, and could not clear it later. Nothing here reads the clipboard: the change count tells
//! whether the copy is still the latest one. Call from the main thread.

use std::{
    sync::atomic::{AtomicIsize, Ordering},
    time::Duration,
};

use objc2_app_kit::{NSPasteboard, NSPasteboardContentsOptions, NSPasteboardTypeString};
use objc2_foundation::{ns_string, NSString};

/// How long a secret stays on the clipboard; the UI says so (`CLIPBOARD_SECONDS` in src/lib/vaultKey.ts).
pub const KEEP: Duration = Duration::from_secs(60);
/// MAX_SECRET_BYTES in packages/core/src/secrets.ts.
pub const MAX_BYTES: usize = 64 * 1024;

/// Change count of the latest secret copy; no pasteboard has a negative one.
static LATEST: AtomicIsize = AtomicIsize::new(-1);

/// Returns the change count to pass to `clear`.
pub fn copy(text: &str) -> Result<isize, String> {
    let change = copy_to(&NSPasteboard::generalPasteboard(), text)?;
    LATEST.store(change, Ordering::Relaxed);
    Ok(change)
}

/// Empties the clipboard unless something else was copied since.
pub fn clear(change: isize) {
    clear_from(&NSPasteboard::generalPasteboard(), change);
}

/// For quitting before the timer runs out.
pub fn clear_latest() {
    clear(LATEST.load(Ordering::Relaxed));
}

fn copy_to(pasteboard: &NSPasteboard, text: &str) -> Result<isize, String> {
    // Stays off the user's other devices (Universal Clipboard).
    pasteboard.prepareForNewContentsWithOptions(NSPasteboardContentsOptions::CurrentHostOnly);
    // SAFETY: a constant string exported by AppKit.
    let string_type = unsafe { NSPasteboardTypeString };
    if !pasteboard.setString_forType(&NSString::from_str(text), string_type) {
        return Err("macOS refused to copy".into());
    }
    // Asks clipboard managers not to keep it, see nspasteboard.org.
    pasteboard.setString_forType(ns_string!(""), ns_string!("org.nspasteboard.ConcealedType"));
    Ok(pasteboard.changeCount())
}

fn clear_from(pasteboard: &NSPasteboard, change: isize) {
    if pasteboard.changeCount() == change {
        pasteboard.clearContents();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clears_only_its_own_copy() {
        // A private pasteboard: the test must not touch the user's clipboard.
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        let read = || {
            pasteboard
                .stringForType(unsafe { NSPasteboardTypeString })
                .map(|s| s.to_string())
        };
        let first = copy_to(&pasteboard, "fake ключ").unwrap();
        assert_eq!(read().as_deref(), Some("fake ключ"));
        let second = copy_to(&pasteboard, "second").unwrap();
        clear_from(&pasteboard, first);
        assert_eq!(read().as_deref(), Some("second"));
        clear_from(&pasteboard, second);
        assert_eq!(read(), None);
    }
}
