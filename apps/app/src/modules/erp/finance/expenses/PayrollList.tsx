import { useShowBranch } from '../../../../shell/branch';
import { useCallback, useId, useMemo, useState } from 'react';
import { isApiError, newIdempotencyKey, type PayrollEntry } from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import { CategoryBar } from '../../../../ui/CategoryBar';
import { MovingRows } from '../../../../ui/MovingRows';
import { shares } from '../../../../ui/shares';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { AmountField } from './AmountField';
import { canRecordExpense } from './expenses';
import { AddButton, Columns, ReadFailed, What } from './LedgerParts';
import { LedgerSheet, PlaceSelect, useLedgerWrite } from './LedgerSheet';
import { LEDGER_ES as T } from './ledgerStrings';
import {
  type Gap,
  missingPayroll,
  monthLabel,
  monthName,
  monthStart,
  payrollMonths,
  payrollOf,
  shiftMonth,
} from './month';
import type { ClosedDays } from '../goals';
import {
  addDays,
  deleteQuestion,
  lastWeek,
  payrollCreateBody,
  payrollUpdateBody,
  periodLabel,
  periodOk,
} from './payroll';
import './fixedCosts.css';
import { toast } from 'sonner';

/** Months back the list reaches, and days ahead for a period recorded before it ends. */
const HISTORY_MONTHS = 11;
const AHEAD_DAYS = 31;
/** One colour per period, by turns: none is a concept of the restaurant. */
const WEEK_COLORS = ['lila', 'celeste', 'naranja', 'lima', 'rosa', 'amarillo'].map(
  (c) => `var(--palette-${c})`,
);

interface Loaded {
  entries: PayrollEntry[];
  closed: ClosedDays;
}

/**
 * Finanzas › Nómina (#1117, #2061): what was paid in a month, by week. A period counts in the
 * month it ends in; the weeks with nothing recorded go first.
 */
export function Payroll({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  // the list is of every branch
  useShowBranch(null);
  const today = useBusinessDate();
  const canWrite = canRecordExpense(admin.role);
  const [editing, setEditing] = useState<PayrollEntry | Gap | 'new' | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  /** The last one saved, until the month changes: it can count in another. */
  const [saved, setSaved] = useState<PayrollEntry | null>(null);

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const [entries, places] = await Promise.all([
      api.listAll('listPayrollEntries', {
        query: {
          // six days more: a period of the month before can cover the first week
          start: addDays(shiftMonth(monthStart(today), -HISTORY_MONTHS), -6),
          end: addDays(today, AHEAD_DAYS),
          limit: 200,
        },
      }),
      api.listAll('listLocations'),
    ]);
    return { entries, closed: new Map(places.map((l) => [l.id, l.closed_weekdays ?? []])) };
  }, [api, today]);
  const { data, failed, reload, change } = useServerData(
    fetchIt,
    today,
    onExpired,
    T.payroll.error,
  );

  const months = payrollMonths(data?.entries ?? [], today).filter(
    (m) => m >= shiftMonth(monthStart(today), -HISTORY_MONTHS),
  );
  const month = chosen !== null && months.includes(chosen) ? chosen : monthStart(today);
  const rows = useMemo(() => payrollOf(data?.entries ?? [], month), [data, month]);
  const gaps = useMemo(
    () => (data === null ? [] : missingPayroll(locations, data.entries, month, today, data.closed)),
    [data, locations, month, today],
  );
  /** The periods of the month from the oldest, so a new one takes no colour from another. */
  const periods = useMemo(
    () => [...new Set(rows.map((p) => periodLabel(p.period_start, p.period_end)))].reverse(),
    [rows],
  );
  const colorOf = (period: string) =>
    WEEK_COLORS[periods.indexOf(period) % WEEK_COLORS.length] ?? '';
  const percents = shares(rows.map((p) => p.amount));
  const placeName = (id: string) => locations.find((l) => l.id === id)?.name ?? '';
  const under = (...words: (string | false | undefined)[]) => {
    const said = words.filter(Boolean).join(' · ');
    return said !== '' && <small>{said}</small>;
  };

  return (
    <div className="expenses">
      <div className="expenses-head">
        <div className="ledger-month field">
          <select
            aria-label={T.payroll.month}
            value={month}
            disabled={data === null}
            onChange={(e) => {
              setSaved(null);
              setChosen(e.target.value);
            }}
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </div>
        {canWrite && (
          <AddButton
            label={T.payroll.add}
            disabled={data === null}
            onClick={() => {
              setEditing('new');
            }}
          />
        )}
      </div>
      {saved !== null && monthStart(saved.period_end) !== month && (
        <p className="notice" role="status">
          {T.payroll.elsewhere(
            formatCentavos(saved.amount),
            monthLabel(monthStart(saved.period_end)).toLowerCase(),
          )}
        </p>
      )}
      {failed !== null && <ReadFailed text={data === null ? failed : T.stale} onRetry={reload} />}
      {data === null ? (
        failed === null && (
          <p className="hint" role="status">
            {T.payroll.loading}
          </p>
        )
      ) : (
        <div className="expenses-sheet">
          <CategoryBar
            title={T.payroll.title(monthName(month, today))}
            parts={periods.map((id) => ({
              id,
              name: id,
              color: colorOf(id),
              value: rows
                .filter((p) => periodLabel(p.period_start, p.period_end) === id)
                .reduce((sum, p) => sum + p.amount, 0),
            }))}
          />
          <MovingRows of={rows}>
            {rows.length + gaps.length === 0 ? (
              <p className="expenses-none" role="status">
                {T.payroll.empty}
              </p>
            ) : (
              <>
                <Columns look="is-payroll" names={Object.values(T.payroll.columns)} />
                <ul className="expenses-table" aria-label={T.payroll.list}>
                  {gaps.map((g) => (
                    <li
                      key={g.place.id + g.start}
                      className="ledger-line is-payroll"
                      data-row={g.place.id + g.start}
                    >
                      <What>
                        <b>{periodLabel(g.start, g.end)}</b>
                        {under(locations.length > 1 && g.place.name, T.payroll.none)}
                      </What>
                      {canWrite && (
                        <CaptureButton
                          gap={g}
                          onClick={() => {
                            setEditing(g);
                          }}
                        />
                      )}
                    </li>
                  ))}
                  {rows.map((p, at) => {
                    const period = periodLabel(p.period_start, p.period_end);
                    return (
                      <li key={p.id} className="ledger-line is-payroll" data-row={p.id}>
                        <What
                          onOpen={
                            canWrite
                              ? () => {
                                  setEditing(p);
                                }
                              : undefined
                          }
                        >
                          <b className="ledger-week">
                            <i style={{ background: colorOf(period) }} aria-hidden="true" />
                            {period}
                          </b>
                          {under(
                            locations.length > 1 && placeName(p.location_id),
                            p.area != null && T.payroll.areas[p.area],
                          )}
                        </What>
                        <span className="ledger-detail">{percents[at]}</span>
                        <span className="expense-money">{formatCentavos(p.amount)}</span>
                      </li>
                    );
                  })}
                </ul>
                <p className="ledger-line ledger-total is-payroll" data-row="total">
                  <span className="expense-what">{T.payroll.total}</span>
                  <b className="expense-money">
                    {formatCentavos(rows.reduce((sum, p) => sum + p.amount, 0))}
                  </b>
                </p>
              </>
            )}
          </MovingRows>
        </div>
      )}
      {editing !== null && (
        <PayrollSheet
          admin={admin}
          today={today}
          row={editing !== 'new' && 'id' in editing ? editing : null}
          gap={editing !== 'new' && 'place' in editing ? editing : undefined}
          onClose={() => {
            setEditing(null);
          }}
          onReload={() => {
            setEditing(null);
            reload();
          }}
          onSaved={(made, retried) => {
            change((d) => ({
              ...d,
              entries: [made, ...d.entries.filter((p) => p.id !== made.id)],
            }));
            setSaved(made);
            setEditing(null);
            toast.success(T.payroll.saved);
            if (retried) reload();
          }}
          onDeleted={(gone) => {
            change((d) => ({ ...d, entries: d.entries.filter((p) => p.id !== gone.id) }));
            setSaved(null);
            setEditing(null);
            toast.success(T.payroll.deleted);
          }}
        />
      )}
    </div>
  );
}

/** Opens the capture of a week with nothing recorded. */
export function CaptureButton({ gap, onClick }: { gap: Gap; onClick: () => void }) {
  return (
    <button
      type="button"
      className="btn btn-primary ledger-capture"
      aria-label={T.payroll.captureOf(periodLabel(gap.start, gap.end), gap.place.name)}
      onClick={onClick}
    >
      {T.payroll.capture}
    </button>
  );
}

export function PayrollSheet({
  admin,
  today,
  row,
  gap,
  onClose,
  onReload,
  onSaved,
  onDeleted,
}: {
  admin: AdminContextValue;
  today: string;
  row: PayrollEntry | null;
  /** The week and branch a new entry is for. */
  gap?: Gap | undefined;
  onClose: () => void;
  onReload: () => void;
  /** `retried`: the answer can be an old one, so the list is read again. */
  onSaved: (made: PayrollEntry, retried: boolean) => void;
  /** The entry was archived. Only an existing entry has it. */
  onDeleted?: (gone: PayrollEntry) => void;
}) {
  const { api, onExpired, locations } = admin;
  const ids = useId();
  /** What it opened with. */
  const [first] = useState(() => {
    const onlyPlace = locations.length === 1 ? (locations[0]?.id ?? '') : '';
    const week = gap ?? lastWeek(today);
    return row === null
      ? { cents: 0, place: gap?.place.id ?? onlyPlace, start: week.start, end: week.end }
      : {
          cents: row.amount,
          place: row.location_id,
          start: row.period_start,
          end: row.period_end,
        };
  });
  const [cents, setCents] = useState(first.cents);
  const [place, setPlace] = useState(first.place);
  const [start, setStart] = useState(first.start);
  const [end, setEnd] = useState(first.end);
  const { busy, unanswered, failure, stale, run } = useLedgerWrite(onExpired);
  const [key] = useState(newIdempotencyKey);
  const badPeriod = start !== '' && end !== '' && !periodOk(start, end);
  const dirty =
    cents !== first.cents || place !== first.place || start !== first.start || end !== first.end;
  const ready = cents > 0 && place !== '' && periodOk(start, end) && (row === null || dirty);

  const create = async (again: boolean) => {
    onSaved(
      await api.call('createPayrollEntry', {
        body: payrollCreateBody({ cents, place, start, end }),
        idempotencyKey: key,
      }),
      again,
    );
  };
  const update = async (old: PayrollEntry, again: boolean) => {
    const path = { id: old.id };
    try {
      onSaved(
        await api.call('updatePayrollEntry', {
          path,
          body: payrollUpdateBody(old, { cents, start, end }),
        }),
        again,
      );
    } catch (error) {
      if (!again || !isApiError(error) || error.code !== 'version_conflict') throw error;
      // the first try may be what changed it; if this read fails too, it is still not known
      const now = await api.call('getPayrollEntry', { path });
      if (now.amount !== cents || now.period_start !== start || now.period_end !== end) throw error;
      onSaved(now, again);
    }
  };
  const remove = async (gone: PayrollEntry) => {
    try {
      await api.call('archivePayrollEntry', { path: { id: gone.id } });
    } catch (error) {
      // already gone: the same outcome the user asked for
      if (!isApiError(error) || error.code !== 'not_found') throw error;
    }
    onDeleted?.(gone);
  };

  return (
    <LedgerSheet
      title={row === null ? T.payroll.add : T.payroll.edit}
      dirty={dirty}
      ready={ready}
      saving={busy === 'save'}
      unanswered={unanswered}
      failure={failure}
      onSave={() => {
        void run('save', (again) => (row === null ? create(again) : update(row, again)));
      }}
      onClose={() => {
        if (stale.current) onReload();
        else onClose();
      }}
      onReload={onReload}
      remove={
        row !== null && onDeleted !== undefined
          ? {
              label: T.payroll.remove,
              question: deleteQuestion(
                locations.find((l) => l.id === row.location_id)?.name ?? '',
                row.period_start,
                row.period_end,
              ),
              body: T.payroll.removeBody,
              busy: busy === 'delete',
              onYes: () => {
                void run('delete', () => remove(row));
              },
            }
          : undefined
      }
    >
      <AmountField cents={cents} hint={T.payroll.amountHint} onChange={setCents} />
      {(locations.length > 1 || row !== null) && (
        <PlaceSelect
          id={`${ids}-place`}
          locations={locations}
          value={place}
          disabled={row !== null}
          onChange={setPlace}
        />
      )}
      <div className="ledger-dates">
        <div className="field">
          <label htmlFor={`${ids}-start`}>{T.payroll.start}</label>
          <input
            id={`${ids}-start`}
            type="date"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor={`${ids}-end`}>{T.payroll.end}</label>
          <input
            id={`${ids}-end`}
            type="date"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
            }}
          />
        </div>
      </div>
      {badPeriod && (
        <p className="notice notice-error" role="alert">
          {T.payroll.badPeriod}
        </p>
      )}
    </LedgerSheet>
  );
}
