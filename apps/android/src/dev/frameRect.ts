import type { ViewStyle } from "react-native";

/**
 * Browser preview: the phone frame's on-screen rect, so modals (portaled to <body> by
 * react-native-web) stay inside the frame. Never set on Android, where this returns undefined.
 */
let rect: { left: number; top: number; width: number; height: number } | null = null;

export function setFrameRect(next: typeof rect): void {
  rect = next;
}

export function frameRectStyle(): ViewStyle | undefined {
  if (!rect) return undefined;
  return { position: "absolute", ...rect, flex: undefined, borderRadius: 36, overflow: "hidden" };
}
