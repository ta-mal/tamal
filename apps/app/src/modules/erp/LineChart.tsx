import { type CSSProperties, type KeyboardEvent, useId, useState } from 'react';
import { labelHalf, labelStep, plot } from './finance/board';
import './finance/board.css';

/** A smooth line that is flat at each point, so it never goes past a day's own figure. */
const curve = (points: readonly (readonly [number, number])[]): string =>
  points
    .map(([x, y], i) => {
      const before = points[i - 1];
      if (before === undefined) return `M${x} ${y}`;
      const middle = (before[0] + x) / 2;
      return `C${middle} ${before[1]} ${middle} ${y} ${x} ${y}`;
    })
    .join('');

/** The points that follow one another; a point with no figure cuts the line. */
function runs(values: readonly (number | null)[]): { i: number; value: number }[][] {
  const found: { i: number; value: number }[][] = [[]];
  values.forEach((value, i) => {
    if (value === null) found.push([]);
    else found.at(-1)?.push({ i, value });
  });
  return found.filter((run) => run.length > 0);
}

/** The chart on a 320 px phone, and from where it is wide (`board.css`, `.board-days`). */
const NARROW = 230;
const WIDE = 480;

export interface ChartLine {
  /** Its colour (`board.css`). The profit's figures go under it, and one below zero is a loss. */
  tone: 'sales' | 'profit' | 'tickets' | 'average';
  label: string;
  /** One per point; null where there is no figure. */
  values: readonly (number | null)[];
}

/**
 * Lines over the days, weeks or months of a period. At rest each one says its best point; under
 * the pointer or with the focus, that point says its own. A figure below zero goes under the zero
 * line, with its minus sign.
 */
export function LineChart({
  title,
  lines,
  before,
  names,
  format,
  say,
  onOpen,
}: {
  title: string;
  lines: readonly ChartLine[];
  /** The compared period, a dashed line; null without it. */
  before: { label: string; values: readonly (number | null)[] } | null;
  /** The name of each point. */
  names: readonly string[];
  format: (value: number) => string;
  /** A point in words, for a screen reader. */
  say: (i: number) => string;
  /** Each point is a button that opens its figures; left out, the chart is one picture, and the arrows go over it. */
  onOpen?: (i: number) => void;
}) {
  const id = useId();
  /** The one the keyboard is on, or else under the pointer, says its figures. */
  const [over, setOver] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const at = focused ?? over;
  const count = names.length;
  const past = before?.values ?? [];
  const scale = plot([...lines.flatMap((l) => l.values), ...past].map((v) => [v ?? 0, 0] as const));
  const x = (i: number) => ((i + 0.5) / count) * 100;
  const line = (run: { i: number; value: number }[]) =>
    curve(run.map((p) => [x(p.i), 100 - scale.at(p.value)]));
  const labels = lines.flatMap(({ tone, values }) => {
    if (at !== null) return [{ i: at, tone, value: values[at] ?? null }];
    const known = values.flatMap((value, i) => (value === null ? [] : [{ i, tone, value }]));
    const best = known.reduce<(typeof known)[number] | null>(
      (top, p) => (top === null || p.value > top.value ? p : top),
      null,
    );
    const low = known.reduce<(typeof known)[number] | null>(
      (least, p) => (least === null || p.value < least.value ? p : least),
      null,
    );
    return [
      ...(best === null ? [] : [best]),
      ...(tone === 'profit' && low !== null && low.value < 0 && count > 1 ? [low] : []),
    ];
  });
  // the last one always says its name: it is the one that can be short, or today
  const says = (i: number, width: number) => (count - 1 - i) % labelStep(names, width) === 0;
  return (
    <section className="board-chart card card-glass" aria-labelledby={id}>
      <div className="board-chart-head">
        <h2 id={id}>{title}</h2>
        <p aria-hidden="true">
          {/* one line alone is already named by the title */}
          {lines.length > 1 &&
            lines.map((l) => (
              <span key={l.tone} className={`is-${l.tone}`}>
                {l.label}
              </span>
            ))}
          {before !== null && <span className="is-before">{before.label}</span>}
        </p>
      </div>
      <div
        className="board-plot"
        data-testid="chart"
        {...(onOpen === undefined && {
          role: 'img',
          tabIndex: 0,
          onKeyDown: (e: KeyboardEvent) => {
            const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (step === undefined) return;
            e.preventDefault();
            setFocused(Math.min(count - 1, Math.max(0, (at ?? count) + step)));
          },
          onBlur: () => {
            setFocused(null);
          },
          'aria-label': names.map((_, i) => say(i)).join('; '),
        })}
      >
        <div className="board-lines" aria-hidden="true">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none">
            {lines.map(({ tone, values }) => (
              <g key={tone} className={`is-${tone}`}>
                {runs(values).map((run) => (
                  <g key={run[0]?.i}>
                    <path
                      className="board-area"
                      d={`${line(run)}V${100 - scale.zero}H${x(run[0]?.i ?? 0)}Z`}
                    />
                    <path className="board-line" d={line(run)} />
                  </g>
                ))}
              </g>
            ))}
            {past.some((v) => v !== null) && (
              <path
                className="board-line is-before"
                data-testid="before-line"
                d={runs(past)
                  .map((run) =>
                    // one point alone is a short dash
                    run.length === 1
                      ? run.map((p) => `M${x(p.i) - 3} ${100 - scale.at(p.value)}h6`).join('')
                      : line(run),
                  )
                  .join('')}
              />
            )}
          </svg>
          {scale.zero > 0 && (
            <span className="board-zero" style={{ bottom: `${scale.zero}%` }}>
              {format(0)}
            </span>
          )}
          {lines.flatMap(({ tone, values }) =>
            values.map((value, i) =>
              value === null ? null : (
                <i
                  key={`${tone}-${i}`}
                  className={tone === 'profit' && value < 0 ? 'is-profit is-loss' : `is-${tone}`}
                  style={{ left: `${x(i)}%`, bottom: `${scale.at(value)}%` }}
                />
              ),
            ),
          )}
          {labels.map(({ i, tone, value }) => {
            const y = scale.at(value ?? 0);
            // the profit goes under its point, away from the sales, where there is room for it
            const under = tone === 'profit' && ((value ?? 0) < 0 || y > 16);
            return (
              <b
                key={`${tone}-${i}`}
                className={`mono is-${tone}${(value ?? 0) < 0 ? ' is-loss' : ''}${under ? ' is-under' : ''}`}
                style={{ '--x': `${x(i)}%`, bottom: `${y}%` } as CSSProperties}
              >
                {value === null ? '—' : format(value)}
              </b>
            );
          })}
        </div>
        <div
          className="board-days"
          onPointerLeave={() => {
            setOver(null);
          }}
        >
          {names.map((name, i) => {
            const label = (
              <span
                className={[!says(i, NARROW) && 'not-narrow', !says(i, WIDE) && 'not-wide']
                  .filter(Boolean)
                  .join(' ')}
                style={
                  {
                    '--from': `${(i / count) * 100}cqw`,
                    '--to': `${x(i)}cqw`,
                    '--half': `${labelHalf(name)}px`,
                  } as CSSProperties
                }
              >
                {name}
              </span>
            );
            const enter = () => {
              setOver(i);
            };
            return onOpen === undefined ? (
              // a finger leaves as it lifts: the click keeps the point it touched
              <div key={i} onPointerEnter={enter} onClick={enter}>
                {label}
              </div>
            ) : (
              <button
                key={i}
                type="button"
                aria-haspopup="dialog"
                aria-label={say(i)}
                onPointerEnter={enter}
                onFocus={(e) => {
                  // a tap leaves the focus too; the pointer still chooses then
                  if (e.currentTarget.matches(':focus-visible')) setFocused(i);
                }}
                onBlur={() => {
                  setFocused(null);
                }}
                onClick={() => {
                  onOpen(i);
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
