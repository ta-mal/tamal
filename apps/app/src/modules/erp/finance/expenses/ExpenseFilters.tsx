import { useRef, useState } from 'react';
import { Icon } from '../../../../ui/Icon';
import type { PaymentMethod } from '@tamal/api-client';
import type { DateRange } from '../summary';
import { filterDay } from './expenses';
import { EXPENSES_ES } from './expensesStrings';

const T = EXPENSES_ES.filters;

interface Option {
  value: string;
  label: string;
}

const isWhole = (r: DateRange) => filterDay(r.start) !== null && filterDay(r.end) !== null;

/** From, until, type and payment method. A date counts once it is whole and in order. */
export function ExpenseFilters({
  range,
  category,
  categories,
  method,
  methods,
  active,
  onRange,
  onCategory,
  onMethod,
  onClear,
}: {
  range: DateRange;
  category: string;
  categories: readonly Option[];
  method: PaymentMethod | '';
  methods: readonly Option[];
  /** Something is filtered: "Quitar filtros" shows. */
  active: boolean;
  onRange: (range: DateRange) => void;
  onCategory: (id: string) => void;
  onMethod: (method: string) => void;
  onClear: () => void;
}) {
  /** The dates as they are being typed, while they cannot be used. */
  const [draft, setDraft] = useState<DateRange | null>(null);
  const [wasLeft, setWasLeft] = useState(false);
  const categoryRef = useRef<HTMLSelectElement>(null);
  const shown = draft ?? range;
  const whole = isWhole(shown);
  const problem = !whole ? (wasLeft ? T.needDate : null) : shown.start > shown.end ? T.order : null;

  const typeDates = (next: DateRange) => {
    setWasLeft(false);
    const usable = isWhole(next) && next.start <= next.end;
    setDraft(usable ? null : next);
    if (usable) onRange(next);
  };
  const date = (side: keyof DateRange, label: string) => (
    <input
      type="date"
      aria-label={label}
      aria-invalid={problem !== null && (whole || filterDay(shown[side]) === null)}
      min="2000-01-01"
      max="9999-12-31"
      value={shown[side]}
      onChange={(e) => {
        typeDates({ ...shown, [side]: e.target.value });
      }}
      onBlur={() => {
        setWasLeft(true);
      }}
    />
  );
  const select = (
    label: string,
    all: string,
    value: string,
    options: readonly Option[],
    onPick: (value: string) => void,
  ) => (
    <select
      ref={label === T.category ? categoryRef : undefined}
      aria-label={label}
      value={value}
      onChange={(e) => {
        onPick(e.target.value);
      }}
    >
      <option value="">{all}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );

  return (
    <div className="expense-filters field" role="group" aria-label={T.label}>
      <span className="expense-filters-dates">
        {date('start', T.from)}
        <span>{T.between}</span>
        {date('end', T.to)}
      </span>
      {select(T.category, T.allCategories, category, categories, onCategory)}
      {select(T.method, T.allMethods, method, methods, onMethod)}
      {(active || draft !== null) && (
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            setDraft(null);
            onClear();
            categoryRef.current?.focus(); // this button goes away
          }}
        >
          <Icon name="close" />
          {T.clear}
        </button>
      )}
      {problem !== null && (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
