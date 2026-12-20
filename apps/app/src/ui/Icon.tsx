import type { ReactNode } from 'react';

/**
 * The navigation's icons: 24 px line drawings, drawn here so the app ships no icon library and
 * works with no network. Provisional: the design system (#134) brings its own (lucide).
 *
 * An icon is decoration. The words next to it carry the meaning, so every icon is hidden from
 * screen readers.
 */
const ICONS = {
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
  box: <path d="M3.5 8L12 3.5 20.5 8v8L12 20.5 3.5 16V8zM3.5 8l8.5 4.5L20.5 8M12 12.5v8" />,
  cart: (
    <>
      <path d="M3 4.5h2.5l2.2 10h10l2-7.5H6.6" />
      <circle cx="9" cy="18.5" r="1.4" />
      <circle cx="16.5" cy="18.5" r="1.4" />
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
  bell: <path d="M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15l1.5-2zM10 20.5a2 2 0 004 0" />,
  book: <path d="M5 4.5h11a3 3 0 013 3v12H8a3 3 0 01-3-3v-12zM5 16.5a3 3 0 013-3h11M9 8.5h6" />,
  users: (
    <>
      <circle cx="9" cy="8.5" r="3.2" />
      <path d="M3 19c.6-3.2 3-5 6-5s5.4 1.8 6 5M16 5.6a3.2 3.2 0 010 5.8M18 14.4c1.7.7 2.7 2.3 3 4.6" />
    </>
  ),
  tablet: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M18 11v2" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  send: <path d="M4 12L20 4l-4.5 16-3.5-6.5L4 12zM12 13.5L20 4" />,
  trash: <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5M14 11v5" />,
  back: <path d="M14.5 5.5L8 12l6.5 6.5" />,
  chevronUp: <path d="M6 14.5l6-6 6 6" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4" />,
  receipt: <path d="M6 3.5h12v17l-3-2-3 2-3-2-3 2v-17zM9 8h6M9 12h6" />,
  bag: <path d="M5.5 8h13l-1 11.5h-11L5.5 8zM9 8V6.5a3 3 0 016 0V8" />,
  bolt: <path d="M13 3.5L6 13.5h5.5L10.5 20.5l7-10H12L13 3.5z" />,
  camera: (
    <>
      <path d="M4 8h3l1.5-2.5h7L17 8h3v11H4V8z" />
      <circle cx="12" cy="13" r="3.4" />
    </>
  ),
  truck: (
    <>
      <path d="M3 6.5h11v9H3zM14 10h4l3 3v2.5h-7" />
      <circle cx="7.5" cy="17" r="1.6" />
      <circle cx="17" cy="17" r="1.6" />
    </>
  ),
} as const satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {ICONS[name]}
    </svg>
  );
}
