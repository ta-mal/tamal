import type { ReactNode } from 'react';

/**
 * The app's icons: 24 px line drawings, drawn here so the app ships no icon library and works
 * with no network. Provisional, like the tokens: the design system (#134) will bring its own.
 *
 * An icon is decoration. The words next to it, or the `aria-label` of its button, carry the
 * meaning, so every icon is hidden from screen readers.
 */
const ICONS = {
  back: <path d="M15 5l-7 7 7 7" />,
  chevron: <path d="M9 5l7 7-7 7" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.3" />
      <circle cx="12" cy="12" r="1.3" />
      <circle cx="18.5" cy="12" r="1.3" />
    </>
  ),
  tables: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </>
  ),
  drawer: <path d="M4 13V6a1.5 1.5 0 011.5-1.5h13A1.5 1.5 0 0120 6v7M3 13h18v6H3zM10 16h4" />,
  chart: <path d="M5 20v-9M11 20V5M17 20v-6M3 20h18" />,
  receipt: <path d="M6 3.5h12v17l-3-2-3 2-3-2-3 2v-17zM9 8h6M9 12h6" />,
  box: <path d="M3.5 8L12 3.5 20.5 8v8L12 20.5 3.5 16V8zM3.5 8l8.5 4.5L20.5 8M12 12.5v8" />,
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  clipboard: (
    <>
      <rect x="5" y="4.5" width="14" height="16" rx="2" />
      <path d="M9 4.5v-1h6v1M8.5 12l2 2 4-4M9 17.5h6" />
    </>
  ),
  trash: <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5" />,
  pot: (
    <path d="M5 10h14v6a4 4 0 01-4 4H9a4 4 0 01-4-4v-6zM3 10h18M9.5 7c0-1 1-1 1-2M13.5 7c0-1 1-1 1-2" />
  ),
  cart: (
    <>
      <path d="M3 4.5h2.5l2.2 10h10l2-7.5H6.6" />
      <circle cx="9" cy="18.5" r="1.4" />
      <circle cx="16.5" cy="18.5" r="1.4" />
    </>
  ),
  truck: (
    <>
      <path d="M3 6.5h10V16H3zM13 10h4l3.5 3.5V16H13z" />
      <circle cx="7" cy="17.5" r="1.8" />
      <circle cx="17" cy="17.5" r="1.8" />
    </>
  ),
  percent: (
    <>
      <path d="M18 6L6 18" />
      <circle cx="7.5" cy="7.5" r="2.3" />
      <circle cx="16.5" cy="16.5" r="2.3" />
    </>
  ),
  cash: (
    <>
      <rect x="3" y="6.5" width="18" height="11" rx="2" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8.5" r="3.2" />
      <path d="M3 19c.6-3.2 3-5 6-5s5.4 1.8 6 5M16 5.6a3.2 3.2 0 010 5.8M18 14.4c1.7.7 2.7 2.3 3 4.6" />
    </>
  ),
  bell: <path d="M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15l1.5-2zM10 20.5a2 2 0 004 0" />,
  book: <path d="M5 4.5h11a3 3 0 013 3v12H8a3 3 0 01-3-3v-12zM5 16.5a3 3 0 013-3h11M9 8.5h6" />,
  tablet: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M18 11v2" />
    </>
  ),
  printer: (
    <path d="M7 8V4h10v4M7 17H5a2 2 0 01-2-2v-5a2 2 0 012-2h14a2 2 0 012 2v5a2 2 0 01-2 2h-2M7 14h10v6H7z" />
  ),
  sliders: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0113 0c0 5-6.5 11-6.5 11z" />
      <circle cx="12" cy="10" r="2.4" />
    </>
  ),
  cloudOff: (
    <path d="M4 4l16 16M8.2 8.4A5 5 0 007 18h10.5M10.8 6.1A5 5 0 0117 10a4 4 0 012.7 6.9" />
  ),
  // What this device sent to the server (#143): all of it, or some still on its way.
  cloudDone: (
    <path d="M7 18.5a5 5 0 01-.9-9.9A6 6 0 0117.7 10 4.3 4.3 0 0117 18.5H7zM9 13.2l2.2 2.2 4-4.2" />
  ),
  cloudUp: (
    <path d="M7 18.5a5 5 0 01-.9-9.9A6 6 0 0117.7 10 4.3 4.3 0 0117 18.5H7zM12 16.5v-5M9.8 13.4L12 11.2l2.2 2.2" />
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z" />,
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M9 20h6M12 16v4" />
    </>
  ),
  pulse: <path d="M3 12h4l2.5-6 4 12 2.5-6h5" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5M12 8v.01" />
    </>
  ),
  alert: <path d="M12 4l9 15.5H3L12 4zM12 10v4.5M12 17v.01" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
      <path d="M8 10.5V8a4 4 0 018 0v2.5" />
    </>
  ),
  signOut: <path d="M14 4.5h4.5v15H14M10 8l-4 4 4 4M6 12h9" />,
  // ---- The POS screens (#164, #165) ----
  minus: <path d="M5 12h14" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  bag: <path d="M5.5 8.5h13l-1 11.5h-11l-1-11.5zM9 8.5V7a3 3 0 016 0v1.5" />,
  bolt: <path d="M13 3.5L5.5 13.5H11l-1 7 7.5-10H12l1-7z" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />,
  send: <path d="M20.5 3.5L3.5 10.5l6.5 3 3 6.5 7.5-16.5zM10 13.5l4.5-4.5" />,
  repeat: (
    <path d="M4 12a8 8 0 0113.7-5.7L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 01-13.7 5.7L4 15.5M4 20v-4.5h4.5" />
  ),
} as const satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      className={className === undefined ? 'icon' : `icon ${className}`}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}
