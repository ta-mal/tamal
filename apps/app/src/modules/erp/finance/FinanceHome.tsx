import { useState } from 'react';
import { SlideTabs } from '../../../ui/SlideTabs';
import type { AdminContextValue } from '../../admin/AdminContext';
import type { ModuleScreenProps } from '../../types';
import { CardTerminals } from './expenses/CardTerminalsList';
import { askNewExpense, canRecordExpense } from './expenses/expenses';
import { ExpensesScreen } from './expenses/ExpensesScreen';
import { FixedCosts } from './expenses/FixedCostsList';
import { LEDGER_ES as T } from './expenses/ledgerStrings';
import { MonthView } from './expenses/MonthView';
import { Payroll } from './expenses/PayrollList';
import { FinanceSummary } from './FinanceSummary';
import './finance.css';

const VIEWS = ['summary', 'expenses', 'fixed', 'payroll', 'month', 'terminals'] as const;
type View = (typeof VIEWS)[number];
const OPTIONS = VIEWS.map((value) => ({ value, label: T.views[value] }));

/**
 * Finanzas in one row of tabs (#2058). The navigation knows two sections, Resumen and Gastos y
 * nómina: every tab but the first is of the second, which opens on Gastos.
 */
export function FinanceHome({
  admin,
  section,
  onSection,
  toModule,
}: { admin: AdminContextValue } & Pick<ModuleScreenProps, 'section' | 'onSection' | 'toModule'>) {
  const [last, setLast] = useState<View>('summary');
  // the navigation went back to Resumen: its Gastos y nómina opens on Gastos again
  if (section === 'summary' && last !== 'summary') setLast('summary');
  const inExpenses = section === undefined ? last !== 'summary' : section === 'expenses';
  const view = !inExpenses ? 'summary' : last === 'summary' ? 'expenses' : last;
  const go = (to: View) => {
    setLast(to);
    onSection?.(to === 'summary' ? 'summary' : 'expenses');
  };
  return (
    <div className="ledger-home">
      <SlideTabs look="line" label={T.views.label} options={OPTIONS} value={view} onChange={go}>
        {/* the title of the views whose own headings start one level down */}
        {view !== 'summary' && <h2 className="sr-only">{T.views[view]}</h2>}
        {view === 'summary' ? (
          <FinanceSummary
            admin={admin}
            onOpenExpenses={() => {
              go('expenses');
            }}
            onNewExpense={
              canRecordExpense(admin.role)
                ? () => {
                    askNewExpense();
                    go('expenses');
                  }
                : undefined
            }
            onInventory={toModule?.('inventory')}
            onAlerts={toModule?.('alerts')}
          />
        ) : view === 'expenses' ? (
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
