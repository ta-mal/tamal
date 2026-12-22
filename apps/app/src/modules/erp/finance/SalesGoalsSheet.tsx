import { type SubmitEvent, useEffect, useId, useState } from 'react';
import { isApiError, type SalesGoalWeek } from '@tamal/api-client';
import { connectionStatus } from '../../../connectivity/connectivity';
import { useConnectivity } from '../../../connectivity/store';
import type { AdminContextValue } from '../../admin/AdminContext';
import { Sheet } from '../../pos/floor/FloorSheet';
import '../../pos/floor.css';
import '../../pos/orderSheet.css';
import { pesosText } from '../../pos/pay/pesos';
import { parseWeek } from './goals';
import { dayBars, periodRange, pesos } from './summary';
import { SUMMARY_ES } from './summaryStrings';

const T = SUMMARY_ES.goals;

/** A saved goal as its field's text: whole pesos, centavos only when there are some. */
const fieldText = (week: SalesGoalWeek | undefined, weekday: number): string => {
  const amount = week?.goals.find((g) => g.weekday === weekday)?.amount;
  if (amount === undefined) return '';
  return amount % 100 === 0 ? pesos(amount) : `$${pesosText(amount)}`;
};

/**
 * "Metas de venta" (#1357): a branch's seven daily goals in pesos, beside what each weekday sold
 * this week. An empty day is not measured. Saving replaces the branch's whole week.
 */
export function SalesGoalsSheet({
  admin,
  weeks,
  place,
  today,
  onClose,
  onSaved,
}: {
  admin: AdminContextValue;
  weeks: readonly SalesGoalWeek[];
  /** The branch on screen; '' (all of them) leaves the choice to the person. */
  place: string;
  today: string;
  onClose: () => void;
  onSaved: (week: SalesGoalWeek) => void;
}) {
  const { api, onExpired, locations } = admin;
  const id = useId();
  const form = `${id}-form`;
  const only = locations.length === 1 ? locations[0]?.id : undefined;
  const [branch, setBranch] = useState(place !== '' ? place : (only ?? ''));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const offline = connectionStatus(useConnectivity()) !== 'online';
  const textsOf = (location: string) => {
    const week = weeks.find((w) => w.location_id === location);
    return T.weekdays.map((_, i) => fieldText(week, i + 1));
  };
  const [texts, setTexts] = useState(() => textsOf(branch));

  // what each weekday sold this week, in the chosen branch; a dash while unknown
  const [sold, setSold] = useState<{ branch: string; values: (number | null)[] } | null>(null);
  useEffect(() => {
    if (branch === '') return;
    const live = { on: true };
    const range = periodRange('week', today);
    api
      .call('getIncomeStatement', {
        query: { start: range.start, end: range.end, granularity: 'day', location_id: branch },
      })
      .then((s) => {
        if (!live.on) return;
        const values = dayBars(s.periods, today, 'week', range.start).map((b) => b.sales);
        setSold({ branch, values });
      })
      .catch((e: unknown) => {
        if (live.on && isApiError(e) && e.status === 401) onExpired();
      });
    return () => {
      live.on = false;
    };
  }, [api, branch, today, onExpired]);

  const { goals, invalid } = parseWeek(texts);
  const total = goals.reduce((sum, g) => sum + g.amount, 0);
  const [tried, setTried] = useState(false);

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    setTried(true);
    if (branch === '' || invalid.length > 0 || saving || offline) return;
    setSaving(true);
    setFailure(null);
    try {
      onSaved(
        await api.call('replaceSalesGoals', { path: { locationId: branch }, body: { goals } }),
      );
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else setFailure(isApiError(error) && !error.unreachable ? error.messageEs : T.failed);
      setSaving(false);
    }
  };

  return (
    <Sheet
      title={T.title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-outline btn-block" onClick={onClose}>
            {T.cancel}
          </button>
          <button
            type="submit"
            form={form}
            className="btn btn-primary btn-block"
            disabled={saving || offline || branch === ''}
          >
            {saving ? T.saving : offline ? T.offline : T.save}
          </button>
        </>
      }
    >
      <form id={form} className="goals-form" noValidate onSubmit={(e) => void save(e)}>
        {locations.length > 1 && (
          <div className="field">
            <label htmlFor={`${id}-place`}>{T.place}</label>
            <select
              id={`${id}-place`}
              value={branch}
              disabled={saving}
              onChange={(e) => {
                setBranch(e.target.value);
                setTexts(textsOf(e.target.value));
                setTried(false);
                setFailure(null);
              }}
            >
              <option value="" disabled>
                {T.pickPlace}
              </option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <p className="hint">
          {T.note} {T.past}
        </p>
        {branch !== '' && (
          <>
            <div className="goals-row goals-head" aria-hidden="true">
              <span>{T.day}</span>
              <span>{T.goal}</span>
              <span>{T.thisWeek}</span>
            </div>
            {T.weekdays.map((day, i) => {
              const value = sold?.branch === branch ? (sold.values[i] ?? null) : null;
              return (
                <div className="goals-row" key={day}>
                  <label htmlFor={`${id}-${i}`}>{day}</label>
                  <input
                    id={`${id}-${i}`}
                    className="mono"
                    inputMode="decimal"
                    autoComplete="off"
                    value={texts[i]}
                    aria-invalid={tried && invalid.includes(i + 1)}
                    aria-describedby={`${id}-${i}-sold`}
                    onChange={(e) => {
                      setTexts((t) => t.map((x, j) => (j === i ? e.target.value : x)));
                    }}
                  />
                  <span id={`${id}-${i}-sold`} className="goals-sold mono">
                    <span className="sr-only">{T.thisWeek}: </span>
                    {value === null ? '—' : pesos(value)}
                  </span>
                </div>
              );
            })}
            <p className="goals-row goals-total">
              <span>{T.total}</span>
              <span className="mono" data-testid="goals-total">
                {pesos(total)}
              </span>
            </p>
          </>
        )}
        {tried && invalid.length > 0 && (
          <p className="notice notice-error" role="alert">
            {T.invalid}
          </p>
        )}
        {failure !== null && (
          <p className="notice notice-error" role="alert">
            {failure}
          </p>
        )}
      </form>
    </Sheet>
  );
}
