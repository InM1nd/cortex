import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { defaultStore } from "../lib/storage.ts";

const MIN = 240;
/** The pane right of the divider keeps at least this much room. */
const KEEP = 480;

export function savedWidth(key: string, fallback: number, min = MIN): number {
  const value = Number(defaultStore().getItem(key));
  return Number.isFinite(value) && value >= min ? value : fallback;
}

/**
 * Vertical divider that resizes the pane before it through a CSS variable on `target` (`--list-w` by default).
 * Writes CSS directly while dragging (no re-render per pixel), saves once on release; double-click resets.
 */
export function Resizer({
  target,
  storageKey,
  fallback,
  variable = "--list-w",
  min = MIN,
  max = Infinity,
  label = "Resize list",
  className = "resizer",
}: {
  target: RefObject<HTMLElement | null>;
  storageKey: string;
  fallback: number;
  variable?: string;
  min?: number;
  max?: number;
  label?: string;
  className?: string;
}) {
  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    const host = target.current;
    const pane = event.currentTarget.previousElementSibling;
    if (!host || !pane) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const left = pane.getBoundingClientRect().left;
    const limit = Math.min(max, Math.max(min, host.clientWidth - KEEP));
    let next = Math.round(pane.getBoundingClientRect().width);
    const move = (e: PointerEvent) => {
      next = Math.round(Math.min(Math.max(e.clientX - left, min), limit));
      host.style.setProperty(variable, `${next}px`);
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
    target.current?.style.setProperty(variable, `${fallback}px`);
    defaultStore().setItem(storageKey, String(fallback));
  };
  return <div className={className} role="separator" aria-orientation="vertical" aria-label={label} onPointerDown={start} onDoubleClick={reset} />;
}
