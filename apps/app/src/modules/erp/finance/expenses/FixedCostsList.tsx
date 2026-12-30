import { useShowBranch } from '../../../../shell/branch';
import { useCallback, useId, useMemo, useState } from 'react';
import {
  isApiError,
  newIdempotencyKey,
  type ExpenseCategory,
  type RecurringExpense,
} from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import { CategoryBar } from '../../../../ui/CategoryBar';
import { CategoryChip } from '../../../../ui/CategoryChip';
import { MovingRows } from '../../../../ui/MovingRows';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { AmountField } from './AmountField';
import { canRecordExpense, categoryColor, categoryParts } from './expenses';
import { fixedCostCreateBody, fixedCostUpdateBody, perDay, storedFixedCost } from './fixedCosts';
import { AddButton, Columns, ReadFailed, What } from './LedgerParts';
import { LedgerSheet, PlaceSelect, useLedgerWrite } from './LedgerSheet';
import { LEDGER_ES as T } from './ledgerStrings';
import type { ClosedDays } from '../goals';
import { runsOn } from './month';
import { shortDate } from './payroll';
import './fixedCosts.css';
import { toast } from 'sonner';

interface Loaded {
  costs: RecurringExpense[];
  categories: ExpenseCategory[];
  closed: ClosedDays;
}

/**
 * Finanzas › Costos fijos (#1117, #2061): what the costs running today add up to a month, by
 * category, and each one with what it charges a day; add and edit for `finance.write`.
 */
export function FixedCosts({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  // the list is of every branch
  useShowBranch(null);
  const today = useBusinessDate();
  const canWrite = canRecordExpense(admin.role);
  const [editing, setEditing] = useState<RecurringExpense | 'new' | null>(null);

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const [costs, categories, places] = await Promise.all([
      api.listAll('listRecurringExpenses', { query: { limit: 200 } }),
      // the archived ones too: their costs keep their name and colour
      api.listAll('listExpenseCategories', { query: { include_inactive: true } }),
      api.listAll('listLocations'),
    ]);
    return {
      costs,
      categories,
      closed: new Map(places.map((l) => [l.id, l.closed_weekdays ?? []])),
    };
  }, [api]);
  const { data, failed, reload, change } = useServerData(fetchIt, today, onExpired, T.fixed.error);

  const categories = useMemo(() => new Map(data?.categories.map((c) => [c.id, c])), [data]);
  const running = useMemo(
    () => (data?.costs ?? []).filter((c) => c.period === 'monthly' && runsOn(c, today)),
    [data, today],
  );
  const others = (data?.costs ?? []).filter((c) => !running.includes(c));
  const parts = useMemo(() => categoryParts(running, data?.categories ?? []), [data, running]);
  const daily = (c: RecurringExpense) => perDay(c, data?.closed.get(c.location_id) ?? [], today);

  const row = (c: RecurringExpense, counted: boolean) => {
    const category = categories.get(c.category_id);
    const place = locations.length > 1 && locations.find((l) => l.id === c.location_id)?.name;
    return (
      <li key={c.id} className="ledger-line is-fixed" data-row={c.id}>
        <What
          onOpen={
            canWrite
              ? () => {
                  setEditing(c);
                }
              : undefined
          }
        >
          <b>{c.name}</b>
          <CategoryChip
            name={category?.name ?? T.fixed.unknownCategory}
            color={categoryColor(category)}
          />
          {place && <small>{place}</small>}
        </What>
        <span className="ledger-detail">
          {c.starts_on > today ? (
            T.fixed.starts(shortDate(c.starts_on))
          ) : (
            <>
              <span className="ledger-word">{T.fixed.since} </span>
              {shortDate(c.starts_on)}
            </>
          )}
        </span>
        <span className="ledger-day">
          {counted && (
            <>
              {formatCentavos(daily(c))}
              <span className="ledger-word"> {T.fixed.perDay}</span>
            </>
          )}
        </span>
        <span className="expense-money">
          {formatCentavos(c.amount)}
          {!counted && <small>{T.fixed.periods[c.period]}</small>}
        </span>
      </li>
    );
  };

  return (
    <div className="expenses">
      {canWrite && (
        <div className="expenses-head ledger-head">
          <AddButton
            label={T.fixed.add}
            disabled={data === null}
            onClick={() => {
              setEditing('new');
            }}
          />
        </div>
      )}
      {failed !== null && <ReadFailed text={data === null ? failed : T.stale} onRetry={reload} />}
      {data === null ? (
        failed === null && (
          <p className="hint" role="status">
            {T.fixed.loading}
          </p>
        )
      ) : (
        <div className="expenses-sheet">
          <CategoryBar title={T.fixed.title} label={T.fixed.byCategory} parts={parts} />
          <MovingRows of={data}>
            {data.costs.length === 0 && (
              <p className="expenses-none" role="status">
                {T.fixed.empty}
              </p>
            )}
            {running.length > 0 && (
              <>
                <Columns look="is-fixed" names={Object.values(T.fixed.columns)} />
                <ul className="expenses-table" aria-label={T.fixed.list}>
                  {running.map((c) => row(c, true))}
                </ul>
                {/* the days as they read, added: no statement figure comes from this */}
                <p className="ledger-line ledger-total is-fixed" data-row="total">
                  <span className="expense-what">{T.fixed.total}</span>
                  <span className="ledger-day">
                    {formatCentavos(running.reduce((sum, c) => sum + daily(c), 0))}
                    <span className="ledger-word"> {T.fixed.perDay}</span>
                  </span>
                  <b className="expense-money">
                    {formatCentavos(running.reduce((sum, c) => sum + c.amount, 0))}
                  </b>
                </p>
              </>
            )}
            {others.length > 0 && (
              <>
                <h4 className="ledger-others">{T.fixed.others}</h4>
                <ul className="expenses-table" aria-label={T.fixed.others}>
                  {others.map((c) => row(c, false))}
                </ul>
              </>
            )}
          </MovingRows>
        </div>
      )}
      {editing !== null && data !== null && (
        <FixedCostSheet
          admin={admin}
          today={today}
          categories={data.categories}
          row={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onReload={() => {
            setEditing(null);
            reload();
          }}
          onSaved={(made, retried) => {
            const old = editing === 'new' ? null : editing;
            // a new amount of one that had started is a new row on the server: it takes the old one's place
            change((d) => ({
              ...d,
              costs: d.costs.some((c) => c.id === old?.id)
                ? d.costs.map((c) => (c.id === old?.id ? made : c))
                : [...d.costs, made],
            }));
            setEditing(null);
            toast.success(T.fixed.saved);
            if (retried || (old !== null && old.id !== made.id)) reload();
          }}
        />
      )}
    </div>
  );
}

export function FixedCostSheet({
  admin,
  today,
  categories,
  row,
  onClose,
  onReload,
  onSaved,
}: {
  admin: AdminContextValue;
  today: string;
  categories: readonly ExpenseCategory[];
  row: RecurringExpense | null;
  onClose: () => void;
  onReload: () => void;
  /** `retried`: the answer can be an old one, so the list is read again. */
  onSaved: (made: RecurringExpense, retried: boolean) => void;
}) {
  const { api, onExpired, locations } = admin;
  const ids = useId();
  const [name, setName] = useState(row?.name ?? '');
  const [cents, setCents] = useState(row?.amount ?? 0);
  const [categoryId, setCategoryId] = useState(row?.category_id ?? '');
  const [firstPlace] = useState(
    row?.location_id ?? (locations.length === 1 ? (locations[0]?.id ?? '') : ''),
  );
  const [place, setPlace] = useState(firstPlace);
  /** The day it opened on: the business day can change while it is open. */
  const [firstFrom] = useState(row?.starts_on ?? today);
  const [from, setFrom] = useState(firstFrom);
  const [endsOn, setEndsOn] = useState(row?.ends_on ?? '');
  const { busy, unanswered, failure, stale, run } = useLedgerWrite(onExpired);
  const [key] = useState(newIdempotencyKey);
  const active = categories.filter((c) => c.is_active !== false || c.id === row?.category_id);
  const dirty =
    name !== (row?.name ?? '') ||
    cents !== (row?.amount ?? 0) ||
    categoryId !== (row?.category_id ?? '') ||
    place !== firstPlace ||
    from !== firstFrom ||
    endsOn !== (row?.ends_on ?? '');
  const ready =
    name.trim() !== '' &&
    cents > 0 &&
    categoryId !== '' &&
    place !== '' &&
    from !== '' &&
    (row === null || dirty);

  const create = async (again: boolean) => {
    onSaved(
      await api.call('createRecurringExpense', {
        body: fixedCostCreateBody({ name, cents, categoryId, place, from }),
        idempotencyKey: key,
      }),
      again,
    );
  };
  const update = async (old: RecurringExpense, again: boolean) => {
    const form = { name, cents, categoryId, endsOn };
    try {
      onSaved(
        await api.call('updateRecurringExpense', {
          path: { id: old.id },
          body: fixedCostUpdateBody(old, form),
        }),
        again,
      );
    } catch (error) {
      if (!again || !isApiError(error) || error.code !== 'version_conflict') throw error;
      // the first try may be what changed it; if this read fails too, it is still not known
      const rows = await api.listAll('listRecurringExpenses', {
        query: { include_inactive: true, location_id: old.location_id, limit: 200 },
      });
      const stored = storedFixedCost(rows, old, form);
      if (stored === undefined) throw error;
      onSaved(stored, again);
    }
  };

  return (
    <LedgerSheet
      title={row === null ? T.fixed.add : T.fixed.edit}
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
    >
      <div className="field">
        <label htmlFor={`${ids}-name`}>{T.fixed.name}</label>
        <input
          id={`${ids}-name`}
          type="text"
          maxLength={120}
          placeholder={T.fixed.namePlaceholder}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </div>
      <AmountField cents={cents} hint={T.fixed.amountHint} onChange={setCents} />
      <div className="field">
        <label htmlFor={`${ids}-cat`}>{T.fixed.category}</label>
        <select
          id={`${ids}-cat`}
          value={categoryId}
          onChange={(e) => {
            setCategoryId(e.target.value);
          }}
        >
          <option value="" disabled>
            {T.fixed.pickCategory}
          </option>
          {active.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      {(locations.length > 1 || row !== null) && (
        <PlaceSelect
          id={`${ids}-place`}
          locations={locations}
          value={place}
          disabled={row !== null}
          onChange={setPlace}
        />
      )}
      <div className="field">
        <label htmlFor={`${ids}-from`}>{T.fixed.from}</label>
        <input
          id={`${ids}-from`}
          type="date"
          value={from}
          disabled={row !== null}
          onChange={(e) => {
            setFrom(e.target.value);
          }}
        />
      </div>
      {row !== null && (
        <div className="field">
          <label htmlFor={`${ids}-ends`}>{T.fixed.endsOn}</label>
          <input
            id={`${ids}-ends`}
            type="date"
            value={endsOn}
            min={row.starts_on}
            onChange={(e) => {
              setEndsOn(e.target.value);
            }}
          />
          <small className="hint">{T.fixed.endsHint}</small>
        </div>
      )}
    </LedgerSheet>
  );
}
