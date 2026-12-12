import type { CSSProperties, ReactNode } from "react";

// Stroke icons (24×24, lucide-style). `currentColor`, sized by CSS (`.icon`).
const PATHS = {
  review: "M4 13l3-8h10l3 8v6H4zM4 13h5l1 2h4l1-2h5",
  notes: "M6 3h9l4 4v14H6zM9 11h7M9 15h7M9 7h3",
  map: "M8 8l3 7M15.5 8l-2.5 7M8.2 7h6.6",
  settings:
    "M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1",
  search: "M20 20l-4.5-4.5",
  mac: "M3 4h18v12H3zM8 20h8",
  mic: "M5 11a7 7 0 0 0 14 0M12 18v3",
  code: "M8 7l-5 5 5 5M16 7l5 5-5 5",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  plus: "M12 5v14M5 12h14",
  share: "M12 3v12M7 8l5-5 5 5M5 14v6h14v-6",
  phone: "M8 3h8v18H8zM11 18h2",
  terminal: "M4 6l5 5-5 5M12 18h8",
  board: "M4 5h16v14H4zM9 5v14M15 5v9",
  archive: "M4 5h16v4H4zM6 9v10h12V9M10 13h4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  chevron: "M9 6l6 6-6 6",
  sidebar: "M4 5h16v14H4zM9 5v14",
  rows: "M4 5h16M4 9h10M4 14h16M4 18h10",
  lines: "M4 6h16M4 10h16M4 14h16M4 18h16",
  info: "M12 11v6M12 7.5v.5",
  pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7",
  more: "M5.5 12h1M11.5 12h1M17.5 12h1",
  cards: "M7 3h10v14H7zM4 6v12a2 2 0 0 0 2 2h9",
  close: "M6 6l12 12M18 6L6 18",
  attach: "M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8",
  stop: "M7 7h10v10H7z",
  // Project icons (Settings → project → Icon).
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  briefcase: "M3 8h18v11H3zM8 8V5h8v3M3 13h18",
  book: "M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11",
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z",
  rocket: "M12 15l-3-3c1.5-4 4.5-7.5 10-9-1.5 5.5-5 8.5-9 10zM9 12H5l2-4h4M12 15v4l4-2v-4M6 18c-1 1-1 3-1 3s2 0 3-1",
  target: "M12 12h.01",
  flask: "M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3M7 15h10",
  pen: "M4 20l4-1 11-11-3-3L5 16zM14 6l3 3",
  globe: "M3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9S9.5 5.5 12 3",
  lock: "M7 11V8a5 5 0 0 1 10 0v3",
  chart: "M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6",
  home: "M3 11l9-7 9 7M5 10v10h14V10M10 20v-5h4v5",
  heart: "M12 20s-8-4.5-8-10a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.5-8 10-8 10z",
  star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z",
  flame: "M12 21a6 6 0 0 0 6-6c0-4-3-6-4-10-2 2-3 4-3 6-1-1-2-2-2-3-2 2-3 4-3 7a6 6 0 0 0 6 6z",
  music: "M9 18V5l11-2v13",
  plane: "M3 12l18-8-7 18-3-7z",
  cpu: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
  users: "M3 20c0-3 2.7-5 6-5s6 2 6 5M16 15c2.8 0 5 1.8 5 4.5M15.5 4.3a3.5 3.5 0 0 1 0 6.4",
  sun: "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z",
  alert: "M12 4l9 16H3zM12 10v4M12 17v.5",
  collapse: "M4 5h16v14H4zM9 5v14M15 10l-2 2 2 2",
  expand: "M4 5h16v14H4zM9 5v14M13 10l2 2-2 2",
} as const;

// Shapes that need circles/rects in addition to the path.
const EXTRA: Partial<Record<keyof typeof PATHS, ReactNode>> = {
  map: (
    <>
      <circle cx="6" cy="7" r="2.2" />
      <circle cx="17" cy="6" r="2.2" />
      <circle cx="12" cy="17" r="2.6" />
    </>
  ),
  settings: <circle cx="12" cy="12" r="3" />,
  search: <circle cx="11" cy="11" r="6" />,
  mic: <rect x="9" y="3" width="6" height="11" rx="3" />,
  info: <circle cx="12" cy="12" r="9" />,
  sun: <circle cx="12" cy="12" r="4" />,
  target: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
    </>
  ),
  globe: <circle cx="12" cy="12" r="9" />,
  lock: <rect x="5" y="11" width="14" height="10" rx="2" />,
  music: (
    <>
      <circle cx="6" cy="18" r="3" />
      <circle cx="17" cy="16" r="3" />
    </>
  ),
  users: <circle cx="9" cy="8" r="3.5" />,
};

export type IconName = keyof typeof PATHS;

/** Line icons offered for projects. */
export const PROJECT_ICONS = ["folder", "briefcase", "book", "bulb", "rocket", "target", "flask", "pen", "code", "terminal", "cpu", "mac", "phone", "globe", "lock", "chart", "home", "users", "heart", "star", "flame", "music", "plane", "board"] as const satisfies readonly IconName[];
export type ProjectIconName = (typeof PROJECT_ICONS)[number];

export function Icon({ name, className, style }: { name: IconName; className?: string; style?: CSSProperties }) {
  return (
    <svg viewBox="0 0 24 24" className={`icon${className ? ` ${className}` : ""}`} style={style} aria-hidden="true">
      {EXTRA[name]}
      <path d={PATHS[name]} />
    </svg>
  );
}
