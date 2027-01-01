import { useLayoutEffect, useRef, useState } from 'react';
import { reducedMotion } from './leaving';

interface GrowBarProps {
  /**
   * From left to right. `value` is in the unit of `max` (centavos, grams); below 0 it is empty.
   * Keep their order when the values change: a part that changes place jumps.
   * `dim`: faded, so the others stand out.
   */
  parts: readonly { id: string; value: number; color: string; dim?: boolean }[];
  /** What a full bar is worth. */
  max: number;
  /** A line at this value, such as a minimum. */
  mark?: number;
  /** What it says. Leave it out when the words beside it already do: a screen reader skips it. */
  label?: string;
}

/** Seconds between a bar and the next one that appear together, up to `STAGGER_MAX` of them. */
const STAGGER = 0.03;
const STAGGER_MAX = 12;

/** One observer for every bar, so the ones that appear together know their turn. */
const waiting = new WeakMap<Element, (turn: number) => void>();
let observer: IntersectionObserver | undefined;
function whenSeen(bar: Element, grow: (turn: number) => void): () => void {
  observer ??= new IntersectionObserver((entries, self) => {
    entries
      .filter((each) => each.isIntersecting)
      .forEach(({ target }, turn) => {
        self.unobserve(target);
        waiting.get(target)?.(Math.min(turn, STAGGER_MAX));
      });
  });
  const mine = observer;
  waiting.set(bar, grow);
  mine.observe(bar);
  return () => {
    mine.unobserve(bar);
  };
}

/** It starts at zero also when it joins a bar that has already grown. */
function Part({
  width,
  delay,
  color,
  dim,
}: {
  width: number;
  delay: number;
  color: string;
  dim: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [born, setBorn] = useState(false);
  useLayoutEffect(() => {
    ref.current?.getBoundingClientRect(); // the browser takes note of the zero it moves from
    setBorn(true);
  }, []);
  return (
    <span
      ref={ref}
      className={`grow-bar-part${born && width > 0 ? ' is-some' : ''}${dim ? ' is-dim' : ''}`}
      style={{
        width: `${String(born ? width : 0)}%`,
        transitionDelay: `${String(delay)}s`,
        background: color,
      }}
    />
  );
}

const percent = (value: number, max: number) =>
  max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;

/**
 * A bar that grows from zero when it comes into view, and from the old value to the new one when
 * it changes. CSS does the moving, so a change halfway goes on from there.
 */
export function GrowBar({ parts, max, mark, label }: GrowBarProps) {
  const ref = useRef<HTMLDivElement>(null);
  /** Its turn among the bars that appeared with it; null until it is seen. */
  const [turn, setTurn] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (ref.current === null) return undefined;
    if (reducedMotion()) {
      setTurn(0);
      return undefined;
    }
    return whenSeen(ref.current, setTurn);
  }, []);
  return (
    <div
      ref={ref}
      className={`grow-bar${parts.length > 1 ? ' is-split' : ''}`}
      {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    >
      <div className="grow-bar-track">
        {parts.map((p) => (
          <Part
            key={p.id}
            width={turn === null ? 0 : percent(p.value, max)}
            delay={(turn ?? 0) * STAGGER}
            color={p.color}
            dim={p.dim === true}
          />
        ))}
      </div>
      {mark !== undefined && (
        <span className="grow-bar-mark" style={{ left: `${String(percent(mark, max))}%` }} />
      )}
    </div>
  );
}
