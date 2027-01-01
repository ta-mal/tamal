import { useEffect, useRef, useState } from 'react';
import type { Destination } from '../modules/access';
import { S } from '../strings';
import { Icon, type IconName } from '../ui/Icon';
import { SlidePanel } from '../ui/SlidePanel';
import { useTravellingMark } from '../ui/SlideTabs';
import { inPos, type Side, sideOf } from './fit';
import { destinationLabel } from './useDestination';

const MARK_MS = 300;
const MORE = 'more';

interface NavigationProps {
  destinations: readonly Destination[];
  current: Destination | null;
  onGo: (key: string) => void;
  /** The office page "Volver" goes back to (`useDestination`). */
  left?: string | undefined;
  /** Alerts nobody has marked as seen: the number on "Alertas", and on "Más", which holds it. */
  pendingAlerts?: number;
  /** TM-2108: places (`Destination.key`) that wear a dot: a dish of hers is ready on Mesas. */
  dotted?: ReadonlySet<string>;
}

/**
 * The app's navigation, twice: a green rail from a tablet up, and a bar at the
 * bottom of a phone. Both are in the page and the stylesheet shows one, from the width of the
 * app (a container query), so turning a tablet or resizing a window never waits for
 * JavaScript. It lists one side of the app at a time, the office or the point of sale, with a
 * button to the other; what is set up once, and what a phone has no room for, is in "Más".
 */
export function Navigation({
  destinations,
  current,
  onGo,
  left,
  pendingAlerts = 0,
  dotted,
}: NavigationProps) {
  const pos = current !== null && inPos(current);
  const side = sideOf(destinations, pos);
  const [opened, setMore] = useState<{ from: 'rail' | 'bar'; pos: boolean } | null>(null);
  const way = useWay(side, current, pos);
  const strips = { side, current, pos, left, pendingAlerts, dotted, onGo };
  const listed = opened?.from === 'rail' ? side.railMore : side.barMore;
  // a permission that goes can change the side, or empty the list, with the panel open
  const more = opened?.pos === pos && listed.length > 0 ? opened.from : null;
  if (more === null && opened !== null) setMore(null);
  // a phone turned: the button that opened it, and its list, are of the layout that is gone
  useEffect(() => {
    if (more === null) return undefined;
    const onResize = () => {
      const strip = document.querySelector(more === 'rail' ? 'nav.rail' : 'nav.tabbar');
      if (strip?.getClientRects().length === 0) setMore(null);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, [more]);
  // On a phone the point of sale is one more row of "Más", after the pages the bar has no room for.
  const withPos = more === 'bar' && !pos ? side.across : undefined;
  const row = (icon: IconName, name: string, d: Destination, key = d.key) => (
    <li key={key}>
      <button
        type="button"
        className="more-item"
        data-module={d.module.id}
        aria-current={key === current?.key ? 'page' : undefined}
        onClick={() => {
          setMore(null);
          onGo(d.key);
        }}
      >
        <Icon name={icon} />
        <b>{name}</b>
        <Count of={[d]} pending={pendingAlerts} />
        <Icon name="open" />
      </button>
    </li>
  );
  const rows = (from: readonly Destination[]) =>
    from.map((d) => row(d.icon, destinationLabel(d), d));
  const phoneOnly = withPos === undefined ? [] : listed.filter((d) => d.module.more === 'phone');

  return (
    <>
      <Strip
        {...strips}
        look="rail"
        way={way}
        onMore={() => {
          setMore({ from: 'rail', pos });
        }}
      />
      <Strip
        {...strips}
        look="tabbar"
        way={way}
        onMore={() => {
          setMore({ from: 'bar', pos });
        }}
      />
      {more !== null && (
        <SlidePanel
          title={S.shell.more}
          onClose={() => {
            setMore(null);
          }}
        >
          <ul className="more-list">
            {rows(phoneOnly)}
            {withPos !== undefined && row('store', S.shell.toPos, withPos, 'pos')}
            {rows(listed.filter((d) => !phoneOnly.includes(d)))}
          </ul>
        </SlidePanel>
      )}
    </>
  );
}

interface StripProps {
  look: 'rail' | 'tabbar';
  side: Side;
  current: Destination | null;
  pos: boolean;
  left: string | undefined;
  pendingAlerts: number;
  dotted: ReadonlySet<string> | undefined;
  way: Way;
  onGo: (key: string) => void;
  onMore: () => void;
}

function Strip({
  look,
  side,
  current,
  pos,
  left,
  pendingAlerts,
  dotted,
  way,
  onGo,
  onMore,
}: StripProps) {
  const ref = useRef<HTMLElement>(null);
  const [items, more] = look === 'rail' ? [side.rail, side.railMore] : [side.bar, side.barMore];
  const inMore = more.some((d) => d.key === current?.key);
  const { across } = side;
  // On a phone "Más" holds the way to the tables, when there is a "Más".
  const crosses = across !== undefined && (look === 'rail' || pos || more.length === 0);
  const back = left !== undefined;
  const other: [IconName, string] = !pos
    ? ['store', S.shell.toPos]
    : back
      ? ['back', S.shell.back]
      : ['chart', S.shell.toOffice];
  useTravellingMark(
    ref,
    inMore ? MORE : (current?.key ?? null),
    [...items.map((d) => d.key), ...(more.length > 0 ? [MORE] : [])],
    MARK_MS,
  );
  // a rail too short for its places: the page on screen stays in view, also when the phone turns
  useEffect(() => {
    const strip = ref.current;
    if (strip === null) return undefined;
    const watch = new ResizeObserver(() => {
      if (strip.scrollHeight > strip.clientHeight)
        strip.querySelector(':scope > [aria-current]')?.scrollIntoView({ block: 'nearest' });
    });
    watch.observe(strip);
    return () => {
      watch.disconnect();
    };
  }, [current?.key]);
  return (
    <nav ref={ref} className={look} data-way={way} aria-label={S.shell.nav}>
      {items.map((d) => (
        <button
          key={d.key}
          type="button"
          className="nav-item"
          data-module={d.module.id}
          aria-current={d.key === current?.key ? 'page' : undefined}
          onClick={() => {
            onGo(d.key);
          }}
        >
          <span className="slide-tabs-mark" aria-hidden="true" />
          <Icon name={d.icon} />
          <span className="nav-label">{destinationLabel(d)}</span>
          <Dot of={[d]} dotted={dotted} />
        </button>
      ))}
      <div className="nav-end">
        {more.length > 0 && (
          <button
            type="button"
            className="nav-item"
            aria-haspopup="dialog"
            aria-current={inMore ? 'true' : undefined}
            onClick={onMore}
          >
            <span className="slide-tabs-mark" aria-hidden="true" />
            <Icon name="more" />
            <span className="nav-label">{S.shell.more}</span>
            <Count of={more} pending={pendingAlerts} />
            <Dot of={more} dotted={dotted} />
          </button>
        )}
        {crosses && (
          <button
            type="button"
            className="nav-item nav-across"
            aria-label={pos && back ? S.shell.backLabel : undefined}
            onClick={() => {
              onGo(pos ? (left ?? across.key) : across.key);
            }}
          >
            <Icon name={other[0]} />
            <span className="nav-label">{other[1]}</span>
          </button>
        )}
      </div>
    </nav>
  );
}

/** How many alerts wait, on whatever holds Alertas. */
function Count({ of, pending }: { of: readonly Destination[]; pending: number }) {
  if (pending === 0 || !of.some((d) => d.module.id === 'alerts')) return null;
  return (
    <span className="nav-count">
      {pending}
      <span className="sr-only"> {S.shell.pending}</span>
    </span>
  );
}

/** TM-2108: a dish of hers is ready, on Mesas or on whatever holds it ("Más"). */
function Dot({
  of,
  dotted,
}: {
  of: readonly Destination[];
  dotted: ReadonlySet<string> | undefined;
}) {
  if (dotted === undefined || !of.some((d) => dotted.has(d.key))) return null;
  // Out of the button's name ("Mesas"): the ready line already says it, as a status.
  return <span className="nav-dot" data-testid="nav-ready-dot" aria-hidden="true" />;
}

type Way = 'on' | 'back' | undefined;

/**
 * Which side the page comes in from (frame.css): the one its place is on. Undefined for the page
 * the app opened on, and in the point of sale: a tap on a screen that moves can be lost (#1332).
 */
function useWay(side: Side, current: Destination | null, pos: boolean): Way {
  const at = [...side.rail, ...side.railMore].findIndex((d) => d.key === current?.key);
  const key = current?.key;
  const [last, setLast] = useState<{ key: string | undefined; at: number; way: Way }>({
    key,
    at,
    way: undefined,
  });
  if (last.key === key) return last.way;
  const way = pos || last.key === undefined ? undefined : at < last.at ? 'back' : 'on';
  setLast({ key, at: pos ? -1 : at, way });
  return way;
}
