import { useState } from 'react';
import { SlideTabs } from '../../../../ui/SlideTabs';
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
const OPTIONS = VIEWS.map((value) => ({ value, label: T.views[value] }));

/** Finanzas › Gastos y nómina: Gastos (the default), Costos fijos, Nómina, the month and Terminales. */
export function ExpensesHome({ admin }: { admin: AdminContextValue }) {
  const [view, setView] = useState<View>('expenses');
  return (
    <div className="ledger-home">
      <SlideTabs
        look="line"
        label={T.views.label}
        options={OPTIONS}
        value={view}
        onChange={setView}
      >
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
      </SlideTabs>
    </div>
  );
}
