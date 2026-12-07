import { useEffect, useRef, type ComponentRef } from "react";
import { ScrollView } from "react-native";
import type { HorizontalScrollProps } from "./HorizontalScroll";

/** Movement beyond this is a pan, not a click, so chip taps still fire. */
const DRAG_THRESHOLD = 5;

/**
 * Browser chip bar: a vertical mouse wheel scrolls it sideways and click-and-drag pans it.
 * A drag swallows the click that follows, so releasing over a chip does not toggle it.
 */
export function HorizontalScroll({ children, contentContainerStyle }: HorizontalScrollProps) {
  const ref = useRef<ComponentRef<typeof ScrollView>>(null);

  useEffect(() => {
    const scroller = (ref.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
    if (!scroller) return;
    let drag: { x: number; left: number; moved: boolean } | null = null;

    const onWheel = (event: WheelEvent) => {
      const { deltaX, deltaY } = event;
      if (Math.abs(deltaY) <= Math.abs(deltaX) || scroller.scrollWidth <= scroller.clientWidth) return;
      const max = scroller.scrollWidth - scroller.clientWidth;
      const next = Math.max(0, Math.min(max, scroller.scrollLeft + deltaY));
      // At either end the wheel falls through to the page so vertical scrolling is never trapped.
      if (next === scroller.scrollLeft) return;
      event.preventDefault();
      scroller.scrollLeft = next;
    };
    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      drag = { x: event.clientX, left: scroller.scrollLeft, moved: false };
    };
    const onMove = (event: PointerEvent) => {
      if (!drag) return;
      const dx = event.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) <= DRAG_THRESHOLD) return;
      if (!drag.moved) window.getSelection()?.removeAllRanges();
      drag.moved = true;
      scroller.style.cursor = "grabbing";
      scroller.style.userSelect = "none";
      scroller.scrollLeft = drag.left - dx;
    };
    const onUp = () => {
      if (!drag) return;
      if (drag.moved) {
        // Swallow the click the browser fires after the drag, then stop listening.
        const swallow = (click: MouseEvent) => {
          click.stopPropagation();
          click.preventDefault();
        };
        scroller.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => scroller.removeEventListener("click", swallow, { capture: true }), 0);
      }
      scroller.style.cursor = "";
      scroller.style.userSelect = "";
      drag = null;
    };

    scroller.addEventListener("wheel", onWheel, { passive: false });
    scroller.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);

  return (
    <ScrollView ref={ref} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={contentContainerStyle} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}
