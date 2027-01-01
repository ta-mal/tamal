import { type ReactNode, useId, useRef, useState } from 'react';
import { customError, type CustomError, type DateRange, isWholeDay, MAX_DAYS } from './dates';
import './dateRow.css';
import { Icon } from './Icon';

/** Mexican Spanish texts of the row. */
const T = {
  period: { label: 'Periodo', from: 'Desde', to: 'Hasta' },
  compare: { label: 'Comparar con', from: 'Comparar desde', to: 'Comparar hasta' },
  between: 'al',
  against: 'contra',
  custom: 'Elegir fechas',
  open: 'Comparar',
  close: 'Quitar',
  closeLabel: 'Quitar comparación',
  errors: {
    missing: 'Escribe las dos fechas',
    order: 'La fecha final no puede ser anterior a la inicial',
    future: 'No se pueden elegir fechas futuras',
    long: `Elige ${MAX_DAYS} días como máximo`,
  } satisfies Record<CustomError, string>,
};

/** A period: one of the shortcuts, or chosen dates. */
export interface DateChoice<V extends string> {
  value: V | 'custom';
  shortcuts: readonly { value: V; label: string }[];
  /** Its dates, whatever was chosen. */
  range: DateRange;
  onPick: (value: V | 'custom') => void;
  /** Only dates that can be asked for. */
  onRange: (range: DateRange) => void;
}

/**
 * The dates of a page, in sight: a period and, when it is asked for, another one to compare it
 * with, which unfolds under the button. It only chooses dates; what they mean is the page's.
 */
export function DateRow<P extends string, C extends string>({
  today,
  period,
  compare,
  children,
}: {
  /** The last day that can be chosen. */
  today: string;
  period: DateChoice<P>;
  compare?: DateChoice<C> & {
    on: boolean;
    onToggle: (on: boolean) => void;
    /** What the two periods need said, as "28 contra 31 días". */
    note: string | null;
  };
  /** What else chooses what the page shows, such as the branch. */
  children?: ReactNode;
}) {
  return (
    <div className="date-row">
      <Dates choice={period} names={T.period} today={today} />
      {compare !== undefined && (
        <>
          <button
            type="button"
            className="btn btn-outline date-row-toggle"
            aria-label={compare.on ? T.closeLabel : undefined}
            onClick={() => {
              compare.onToggle(!compare.on);
            }}
          >
            {compare.on && <Icon name="close" />}
            {compare.on ? T.close : T.open}
          </button>
          <div className={compare.on ? 'date-row-more is-open' : 'date-row-more'}>
            <div>
              <div className="date-row-against">
                <span>{T.against}</span>
                <Dates key={String(compare.on)} choice={compare} names={T.compare} today={today} />
              </div>
              <p role="status">{compare.note}</p>
            </div>
          </div>
        </>
      )}
      {children !== undefined && <div className="date-row-end">{children}</div>}
    </div>
  );
}

function Dates<V extends string>({
  choice: { value, shortcuts, range, onPick, onRange },
  names,
  today,
}: {
  choice: DateChoice<V>;
  names: { label: string; from: string; to: string };
  today: string;
}) {
  const errorId = useId();
  const fromRef = useRef<HTMLInputElement>(null);
  /** The dates as they are being typed, while they cannot be used; `over` is what they replace. */
  const [draft, setDraft] = useState<{
    dates: DateRange;
    side: keyof DateRange;
    over: string;
  } | null>(null);
  const [left, setLeft] = useState(false);
  const over = `${value}:${range.start}:${range.end}`;
  const typed = draft?.over === over ? draft : null;
  const shown = typed?.dates ?? range;
  const found = typed === null ? null : customError(shown.start, shown.end, today);
  // a date half typed is not a mistake yet
  const problem = found === 'missing' && !left ? null : found;
  const isWrong = (side: keyof DateRange): boolean => {
    if (problem === null) return false;
    if (problem === 'missing') return !isWholeDay(shown[side]);
    return problem === 'future' ? shown[side] > today : side === typed?.side;
  };
  const input = (side: keyof DateRange, label: string) => (
    <input
      ref={side === 'start' ? fromRef : undefined}
      type="date"
      aria-label={label}
      aria-invalid={isWrong(side)}
      aria-describedby={isWrong(side) ? errorId : undefined}
      min="2000-01-01"
      max={today}
      value={shown[side]}
      onChange={(e) => {
        const dates = { ...shown, [side]: e.target.value };
        setLeft(false);
        if (customError(dates.start, dates.end, today) === null) {
          setDraft(null);
          onRange(dates);
        } else setDraft({ dates, side, over });
      }}
      onBlur={() => {
        setLeft(true);
      }}
    />
  );
  return (
    <div className="date-row-side field" role="group" aria-label={names.label}>
      <select
        aria-label={names.label}
        value={value}
        onChange={(e) => {
          const next = shortcuts.find((s) => s.value === e.target.value)?.value ?? 'custom';
          setDraft(null);
          onPick(next);
          if (next === 'custom') fromRef.current?.focus();
        }}
      >
        {shortcuts.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
        <option value="custom">{T.custom}</option>
      </select>
      <span className="date-row-dates">
        {input('start', names.from)}
        <span>{T.between}</span>
        {input('end', names.to)}
      </span>
      {problem !== null && (
        <p id={errorId} className="field-error" role="alert">
          {T.errors[problem]}
        </p>
      )}
    </div>
  );
}
