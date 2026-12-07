import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  /** Right-aligned detail, e.g. a count. */
  hint?: string;
  /** Color dot before the label (project color). */
  dot?: string;
}

const MENU_MAX_HEIGHT = 300;
/** Lists longer than this get a filter box. */
const SEARCH_FROM = 9;

/**
 * Chip-style select with a compact popover menu: filter box for long lists, arrow keys, Enter, Esc.
 * Rendered in a portal so scroll containers never clip it.
 */
export function Dropdown<T extends string>({
  value,
  options,
  onChange,
  label,
  placeholder = "Choose…",
  className = "select-chip",
  disabled,
  title,
  footer,
}: {
  value: T;
  options: readonly DropdownOption<T>[];
  onChange: (value: T) => void;
  /** Overrides the button text (e.g. "All tags" when nothing is picked). */
  label?: ReactNode;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  title?: string;
  /** Extra action at the bottom of the menu, e.g. "New project…". */
  footer?: { label: string; onSelect: () => void };
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [position, setPosition] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length === 0 ? options : options.filter((o) => words.every((w) => o.label.toLowerCase().includes(w)));
  const searchable = options.length >= SEARCH_FROM;

  const close = (refocus = true) => {
    setOpen(false);
    setQuery("");
    if (refocus) button.current?.focus();
  };
  const pick = (next: T) => {
    onChange(next);
    close();
  };

  // Below the button, or above it when there's no room; never past the right edge.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const rect = button.current.getBoundingClientRect();
    const width = Math.max(rect.width, 200);
    const below = window.innerHeight - rect.bottom - 8;
    const left = Math.min(rect.left, window.innerWidth - width - 8);
    setPosition(
      below >= Math.min(MENU_MAX_HEIGHT, 160) || below >= rect.top
        ? { left, top: rect.bottom + 4, minWidth: width, maxHeight: Math.min(MENU_MAX_HEIGHT, below) }
        : { left, bottom: window.innerHeight - rect.top + 4, minWidth: width, maxHeight: Math.min(MENU_MAX_HEIGHT, rect.top - 8) },
    );
    setCursor(Math.max(0, options.findIndex((o) => o.value === value)));
  }, [open, options, value]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close(false);
    };
    const onResize = () => close(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
    };
  });

  useEffect(() => {
    menu.current?.querySelector(".dd-item.active")?.scrollIntoView({ block: "nearest" });
  }, [cursor, open]);

  const onKey = (event: ReactKeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((c) => Math.min(c + 1, shown.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = shown[cursor];
      if (option) pick(option.value);
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`${className} dd-button`}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        title={title}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            setOpen(true);
          } else if (open) onKey(event);
        }}
      >
        {current?.dot && <span className="dot" style={{ background: current.dot }} />}
        <span className="truncate">{label ?? current?.label ?? placeholder}</span>
      </button>
      {open &&
        createPortal(
          <div ref={menu} className="dd-menu" style={position} onKeyDown={onKey}>
            {searchable && (
              <input
                className="dd-search"
                autoFocus
                placeholder="Filter…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setCursor(0);
                }}
              />
            )}
            <div className="dd-list" role="listbox">
              {shown.length === 0 && <p className="dd-empty">Nothing matches “{query}”</p>}
              {shown.map((option, i) => (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  className={`dd-item${i === cursor ? " active" : ""}${option.value === value ? " selected" : ""}`}
                  onMouseMove={() => setCursor(i)}
                  onClick={() => pick(option.value)}
                >
                  {option.dot && <span className="dot" style={{ background: option.dot }} />}
                  <span className="grow truncate">{option.label}</span>
                  {option.hint && <small>{option.hint}</small>}
                  <span className="dd-check" aria-hidden>
                    {option.value === value ? "✓" : ""}
                  </span>
                </button>
              ))}
            </div>
            {footer && (
              <button
                type="button"
                className="dd-footer"
                onClick={() => {
                  close();
                  footer.onSelect();
                }}
              >
                {footer.label}
              </button>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
