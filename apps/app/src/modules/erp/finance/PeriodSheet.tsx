import { type SubmitEvent, useId, useState } from 'react';
import { Sheet } from '../../pos/floor/FloorSheet';
import '../../pos/floor.css';
import '../../pos/orderSheet.css';
import {
  addDays,
  comparedRange,
  type CompareChoice,
  customError,
  customRange,
  datesText,
  daysIn,
  latestOtherStart,
  MAX_DAYS,
  parseDay,
} from './periods';
import { type Period, periodRange, previousRange } from './summary';
import { SUMMARY_ES } from './summaryStrings';

const T = SUMMARY_ES.panel;
const PERIODS: readonly Period[] = ['day', 'week', 'month', 'year', 'custom'];
const MODES: readonly CompareChoice[] = ['none', 'previous', 'year', 'other'];

export interface Choice {
  period: Period;
  mode: CompareChoice;
  /** Chosen dates (`custom`) and the start of "Otras fechas" (`other`). */
  from: string;
  to: string;
  other: string;
}

/**
 * "Ver" and "Comparar con" (#1373): a sheet on a phone, a window on a laptop. It says the exact
 * dates of each choice before anything is applied.
 */
export function PeriodSheet({
  choice,
  today,
  onClose,
  onApply,
}: {
  /** What is on screen; `from` and `to` are its dates, whatever the period. */
  choice: Choice;
  today: string;
  onClose: () => void;
  onApply: (choice: Choice) => void;
}) {
  const id = useId();
  const form = `${id}-form`;
  const [period, setPeriod] = useState(choice.period);
  const [mode, setMode] = useState(choice.mode);
  const [from, setFrom] = useState(choice.from);
  const [to, setTo] = useState(choice.to);
  const [typedOther, setOther] = useState(choice.other);

  const range = period === 'custom' ? customRange(from, to, today) : periodRange(period, today);
  const fromError = period === 'custom' ? customError(from, to, today) : null;
  // until a start is typed, "Otras fechas" offers the previous period's
  const other = typedOther === '' && range ? previousRange(range).start : typedOther;
  const latest = range ? latestOtherStart(range, today) : today;
  const otherError =
    mode !== 'other' || range === null
      ? null
      : parseDay(other) === null
        ? T.otherMissing
        : other > latest
          ? T.otherError(datesText({ start: latest, end: latest }))
          : null;
  const valid = range !== null && otherError === null;
  const ends =
    range !== null && parseDay(other) !== null
      ? T.ends(
          datesText({
            start: addDays(other, daysIn(range) - 1),
            end: addDays(other, daysIn(range) - 1),
          }),
          daysIn(range),
        )
      : null;

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (valid) onApply({ period, mode, from, to, other });
  };
  const dateField = (
    name: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    bounds: { min?: string; max: string },
  ) => (
    <div className="finance-date">
      <label htmlFor={`${id}-${name}`}>{label}</label>
      <input
        id={`${id}-${name}`}
        type="date"
        value={value}
        {...bounds}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    </div>
  );
  return (
    <Sheet
      title={T.title}
      onClose={onClose}
      footer={
        <button type="submit" form={form} className="btn btn-primary btn-block" disabled={!valid}>
          {T.apply}
        </button>
      }
    >
      <form id={form} className="finance-period" onSubmit={submit} noValidate>
        <h3 id={`${id}-view`}>{T.view}</h3>
        <div role="group" aria-labelledby={`${id}-view`} className="finance-period-views">
          {PERIODS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              onClick={() => {
                setPeriod(p);
              }}
            >
              {SUMMARY_ES.periods[p]}
            </button>
          ))}
        </div>
        {period === 'custom' ? (
          <>
            <div className="finance-dates">
              {dateField('from', T.from, from, setFrom, {
                min: parseDay(to) === null ? '' : addDays(to, 1 - MAX_DAYS),
                max: today,
              })}
              {dateField('to', T.to, to, setTo, { min: from, max: today })}
            </div>
            {fromError !== null && (
              <p className="finance-period-error" role="alert">
                {T.errors[fromError]}
              </p>
            )}
          </>
        ) : (
          range !== null && <p className="hint">{datesText(range)}</p>
        )}
        <h3 id={`${id}-compare`}>{T.compare}</h3>
        <div role="radiogroup" aria-labelledby={`${id}-compare`} className="finance-period-modes">
          {MODES.map((m) => (
            <label key={m} className={mode === m ? 'is-on' : undefined}>
              <input
                type="radio"
                name={`${id}-mode`}
                checked={mode === m}
                onChange={() => {
                  setMode(m);
                }}
              />
              <span>
                <strong>{T[m]}</strong>
                {m !== 'none' && (
                  <span>
                    {m === 'other'
                      ? T.otherHint
                      : range !== null && datesText(comparedRange(period, range, m))}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
        {mode === 'other' && range !== null && (
          <>
            <div className="finance-dates">
              {dateField('other', T.start, other, setOther, { max: latest })}
              {ends !== null && (
                <p>
                  {ends.lead}
                  <strong>{ends.date}</strong>
                  {ends.tail}
                </p>
              )}
            </div>
            {otherError !== null && (
              <p className="finance-period-error" role="alert">
                {otherError}
              </p>
            )}
          </>
        )}
      </form>
    </Sheet>
  );
}
