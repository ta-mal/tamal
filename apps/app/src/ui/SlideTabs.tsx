import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useEffect,
  useRef,
} from 'react';
import { pictureOf, reducedMotion } from './leaving';

const TRAVEL = { duration: 460, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' }; // --ease-slide

interface SlideTabsProps<V extends string> {
  /** What the options are of, for a screen reader. */
  label: string;
  options: readonly { value: V; label: string }[];
  /** The chosen one; null while a form has none yet. */
  value: V | null;
  onChange: (value: V) => void;
  /** `line`: the sections of a page. `pill` (the default): a filter or a choice. */
  look?: 'line' | 'pill';
  /**
   * The view of the chosen option: it slides to that option's side, and the options are tabs
   * (arrows, Home and End). Left out, only the mark travels and they are toggle buttons: a
   * choice inside a form.
   */
  children?: ReactNode;
}

/** Options in a row with one chosen: its mark travels from one to the other. */
export function SlideTabs<V extends string>({
  label,
  options,
  value,
  onChange,
  look = 'pill',
  children,
}: SlideTabsProps<V>) {
  const ids = useId();
  const strip = useRef<HTMLDivElement>(null);
  const tabs = children !== undefined;
  const at = options.findIndex((o) => o.value === value);
  useTravellingMark(
    strip,
    value,
    options.map((o) => o.value),
  );

  const onKey = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return; // the browser's own: Back
    const last = options.length - 1;
    const next = {
      ArrowRight: at === last ? 0 : at + 1,
      ArrowLeft: at <= 0 ? last : at - 1,
      Home: 0,
      End: last,
    }[event.key];
    const option = next === undefined ? undefined : options[next];
    if (next === undefined || option === undefined) return;
    event.preventDefault();
    onChange(option.value);
    strip.current?.querySelectorAll('button')[next]?.focus({ preventScroll: true });
  };

  return (
    <>
      <div
        ref={strip}
        role={tabs ? 'tablist' : 'group'}
        aria-label={label}
        className={`slide-tabs is-${look}`}
        onKeyDown={tabs ? onKey : undefined}
      >
        {options.map((o, n) => (
          <button
            key={o.value}
            type="button"
            className="slide-tab"
            {...(tabs
              ? {
                  role: 'tab',
                  id: `${ids}-${o.value}`,
                  'aria-selected': n === at,
                  'aria-controls': `${ids}-view`,
                  tabIndex: n === Math.max(at, 0) ? 0 : -1,
                }
              : { 'aria-pressed': n === at })}
            onClick={() => {
              onChange(o.value);
            }}
          >
            <span className="slide-tabs-mark" aria-hidden="true" />
            <span>{o.label}</span>
          </button>
        ))}
      </div>
      {tabs && (
        <SlidingView
          id={`${ids}-view`}
          labelledBy={at < 0 ? undefined : `${ids}-${options[at]?.value ?? ''}`}
          at={at}
          value={value}
        >
          {children}
        </SlidingView>
      )}
    </>
  );
}

/**
 * Every option has its own mark and only the chosen one shows, so at rest it needs no measuring
 * and follows any change of size. On a change it starts from where the last mark is right now,
 * which halfway through a trip is between two options.
 */
export function useTravellingMark(
  strip: RefObject<HTMLElement | null>,
  value: string | null,
  values: readonly string[],
  duration = TRAVEL.duration,
): void {
  const last = useRef(value);
  const order = useRef(values);
  order.current = values;
  useLayoutEffect(() => {
    const before = last.current;
    last.current = value;
    const row = strip.current;
    if (row === null || before === value) return;
    const place = (v: string | null) => order.current.findIndex((each) => each === v);
    const [from, at] = [place(before), place(value)];
    const marks = row.querySelectorAll<HTMLElement>('.slide-tabs-mark');
    const [old, mark] = [marks[from], marks[at]];
    const calm = reducedMotion();
    const button = mark?.parentElement;
    if (old !== undefined && mark !== undefined && !calm) {
      const a = old.getBoundingClientRect();
      mark.getAnimations().forEach((each) => {
        each.cancel();
      });
      const b = mark.getBoundingClientRect();
      mark.animate(
        [
          {
            transform: `translate(${String(a.left - b.left)}px, ${String(a.top - b.top)}px)`,
            width: `${String(a.width)}px`,
          },
          { transform: 'none', width: `${String(b.width)}px` },
        ],
        { ...TRAVEL, duration },
      );
    }
    if (button) reveal(row, button, calm ? 'auto' : 'smooth');
  }, [value, strip, duration]);
  // the strip gets narrower (a window, a phone turned): the chosen one stays in view
  useEffect(() => {
    const row = strip.current;
    if (row === null) return undefined;
    const watch = new ResizeObserver(() => {
      const chosen = row.querySelector<HTMLElement>('[aria-selected=true], [aria-pressed=true]');
      if (chosen !== null) reveal(row, chosen, 'auto');
    });
    watch.observe(row);
    return () => {
      watch.disconnect();
    };
  }, [strip]);
}

/** Only the strip scrolls, never the page. */
function reveal(row: HTMLElement, button: HTMLElement, behavior: ScrollBehavior): void {
  if (row.scrollWidth > row.clientWidth)
    row.scrollTo({
      left: button.offsetLeft - (row.clientWidth - button.offsetWidth) / 2,
      behavior,
    });
}

function SlidingView({
  id,
  labelledBy,
  at,
  value,
  children,
}: {
  id: string;
  labelledBy: string | undefined;
  at: number;
  value: string | null;
  children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const last = useRef(at);
  /** The view React just took away, how far from its place it was, and the height it gave. */
  const departed = useRef<{ picture: HTMLElement; x: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const from = last.current;
    last.current = at;
    const gone = departed.current;
    departed.current = null;
    const box = host.current;
    const view = box?.querySelector<HTMLElement>(':scope > .slide-tabs-pane:not([inert])');
    if (from === at || gone === null || box === null || view == null) return;
    // a tap halfway through: the picture of the trip before goes, so there are never three
    box.querySelectorAll(':scope > .slide-tabs-pane[inert]').forEach((each) => {
      each.remove();
    });
    if (reducedMotion()) return;
    const side = at > from ? box.clientWidth : -box.clientWidth;
    const { picture, x, height } = gone;
    box.append(picture);
    // a shorter view does not cut the one that leaves; a taller one has its room at once
    box.animate([{ minHeight: `${String(height)}px` }, { minHeight: 0 }], TRAVEL);
    const move = (what: HTMLElement, start: number, end: number) =>
      what.animate(
        [
          { transform: `translateX(${String(start)}px)` },
          { transform: `translateX(${String(end)}px)` },
        ],
        TRAVEL,
      );
    move(view, x + side, 0);
    void move(picture, x, -side).finished.then(
      () => {
        picture.remove();
      },
      () => undefined,
    );
  }, [at]);

  return (
    <div
      ref={host}
      role="tabpanel"
      id={id}
      aria-labelledby={labelledBy}
      className="slide-tabs-host"
    >
      <Pane
        key={value}
        onLeave={(pane) => {
          const box = host.current?.getBoundingClientRect();
          departed.current = {
            picture: pictureOf(pane),
            x: pane.getBoundingClientRect().left - (box?.left ?? 0),
            height: box?.height ?? 0,
          };
        }}
      >
        {children}
      </Pane>
    </div>
  );
}

function Pane({
  onLeave,
  children,
}: {
  onLeave: (pane: HTMLElement) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const leave = useRef(onLeave);
  useLayoutEffect(() => {
    const pane = ref.current;
    const tell = leave.current;
    return () => {
      if (pane !== null) tell(pane);
    };
  }, []);
  return (
    <div ref={ref} className="slide-tabs-pane">
      {children}
    </div>
  );
}
