import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { defaultStore } from "../lib/storage.ts";

const MIN = 240;
/** The pane right of the divider keeps at least this much room. */
const KEEP = 480;

export function savedWidth(key: string, fallback: number): number {
  const value = Number(defaultStore().getItem(key));
  return Number.isFinite(value) && value >= MIN ? value : fallback;
}

/**
 * Vertical divider that resizes the first column of `target` through its `--list-w` variable.
 * Writes CSS directly while dragging (no re-render per pixel), saves once on release; double-click resets.
 */
export function Resizer({ target, storageKey, fallback }: { target: RefObject<HTMLElement | null>; storageKey: string; fallback: number }) {
  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    const host = target.current;
    const pane = event.currentTarget.previousElementSibling;
    if (!host || !pane) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const left = host.getBoundingClientRect().left;
    const max = Math.max(MIN, host.clientWidth - KEEP);
    let next = Math.round(pane.getBoundingClientRect().width);
    const move = (e: PointerEvent) => {
      next = Math.round(Math.min(Math.max(e.clientX - left, MIN), max));
      host.style.setProperty("--list-w", `${next}px`);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      defaultStore().setItem(storageKey, String(next));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const reset = () => {
    target.current?.style.setProperty("--list-w", `${fallback}px`);
    defaultStore().setItem(storageKey, String(fallback));
  };
  return <div className="resizer" role="separator" aria-orientation="vertical" aria-label="Resize list" onPointerDown={start} onDoubleClick={reset} />;
}
