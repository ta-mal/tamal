import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { AdminContextValue } from '../../../admin/AdminContext';
import '../finance.css';
import { CardTerminals } from './CardTerminalsList';
import { ExpensesScreen } from './ExpensesScreen';
import { FixedCosts } from './FixedCostsList';
import { LEDGER_ES as T } from './ledgerStrings';
import { MonthView } from './MonthView';
import { Payroll } from './PayrollList';

const VIEWS = ['expenses', 'fixed', 'payroll', 'month', 'terminals'] as const;
type View = (typeof VIEWS)[number];

/** Finanzas › Gastos y nómina: Gastos (the default), Costos fijos, Nómina, the month and Terminales. */
export function ExpensesHome({ admin }: { admin: AdminContextValue }) {
  const [view, setView] = useState<View>('expenses');
  const ids = useId();
  const tabs = useRef<Partial<Record<View, HTMLButtonElement | null>>>({});

  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    const next = VIEWS[(VIEWS.indexOf(view) + step + VIEWS.length) % VIEWS.length] ?? 'expenses';
    setView(next);
    tabs.current[next]?.focus();
  };

  return (
    <div className="ledger-home">
      <div role="tablist" aria-label={T.views.label} className="finance-tabs" onKeyDown={onKey}>
        {VIEWS.map((v) => (
          <button
            key={v}
            ref={(el) => {
              tabs.current[v] = el;
            }}
            type="button"
            role="tab"
            id={`${ids}-${v}`}
            aria-selected={view === v}
            aria-controls={`${ids}-panel`}
            tabIndex={view === v ? 0 : -1}
            className="finance-tab"
            onClick={() => {
              setView(v);
            }}
          >
            {T.views[v]}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${view}`}>
        {view === 'expenses' ? (
          <ExpensesScreen admin={admin} />
        ) : view === 'fixed' ? (
          <FixedCosts admin={admin} />
        ) : view === 'payroll' ? (
          <Payroll admin={admin} />
        ) : view === 'month' ? (
          <MonthView admin={admin} />
        ) : (
          <CardTerminals admin={admin} />
        )}
      </div>
    </div>
  );
}
