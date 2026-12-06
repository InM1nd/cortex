import * as QuickActions from "expo-quick-actions";

/** Android-only shell integrations (share sheet, launcher shortcuts); `nativeShell.web.tsx` no-ops them. */
export { ShareIntentProvider, useShareIntentContext } from "expo-share-intent";
export { useQuickActionRouting } from "expo-quick-actions/router";

/** Launcher long-press shortcuts; icons are drawables written by plugins/withQuickSettingsTile.js. */
export function installQuickActions(): void {
  void QuickActions.setItems([
    { id: "voice", title: "Voice note", icon: "ic_cortex_mic", params: { href: "/capture?mode=voice" } },
    { id: "text", title: "Quick note", icon: "ic_cortex_text", params: { href: "/capture?mode=text" } },
  ]);
}
