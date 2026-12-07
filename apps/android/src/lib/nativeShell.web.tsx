import type { ReactNode } from "react";
import type { SharedPayload } from "./deepLinks";

/** Browser preview: no Android share sheet or launcher shortcuts. */
export function ShareIntentProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

const NO_SHARE: SharedPayload = {};

export function useShareIntentContext() {
  return { hasShareIntent: false, shareIntent: NO_SHARE, resetShareIntent: () => undefined, error: null, isReady: true };
}

export function useQuickActionRouting(): void {}

export function installQuickActions(): void {}
