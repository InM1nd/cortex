import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Button that opens a small panel under it (portal, so scroll containers never clip it). Esc or a click outside closes. */
export function Popover({
  label,
  title,
  className = "select-chip",
  align = "end",
  children,
}: {
  label: ReactNode;
  title?: string;
  className?: string;
  /** Which button edge the panel lines up with. */
  align?: "start" | "end";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const rect = button.current.getBoundingClientRect();
    const width = 260;
    const left = align === "start" ? rect.left : rect.right - width;
    setPosition({ top: rect.bottom + 6, left: Math.max(8, Math.min(left, window.innerWidth - width - 8)), width });
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      // A Dropdown inside the panel portals its menu to <body>; picking from it must not close the panel.
      const inMenu = target instanceof Element && target.closest(".dd-menu") !== null;
      if (!inMenu && !panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", () => setOpen(false), { once: true });
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <>
      <button ref={button} type="button" className={`${className} dd-button`} title={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {label}
      </button>
      {open &&
        createPortal(
          <div ref={panel} className="popover" role="dialog" aria-label={title} style={position}>
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
