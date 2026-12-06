import type { ReactNode } from "react";

/** Android: no frame. The browser build uses `WebPreviewFrame.web.tsx`. */
export function WebPreviewFrame({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
