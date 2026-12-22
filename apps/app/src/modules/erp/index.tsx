import { type ReactNode, useMemo } from 'react';
import { roleHasPermission } from '@tamal/api-client';
import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { useAdmin } from '../admin/AdminContext';
import { DishCosting } from './costing/DishCosting';
import { ExpensesHome } from './finance/expenses/ExpensesHome';
import { FinanceSummary } from './finance/FinanceSummary';
import { StockScreen, type StockAccess } from './StockScreen';
import { askNewExpense, canRecordExpense } from './finance/expenses/expenses';
import { canOpenStock, canSeeMovements, useTabletErp } from '../../shell/tabletErp';

const noop = () => undefined;

/**
 * The business family (reports, inventory, purchasing, costs, finance, alerts). The screens
 * that exist are listed by module and section; the rest still show their placeholder.
 *
 * Most screens need the signed-in account's API client (`AdminContext`), so a tablet shows
 * placeholders for them. The stock screen also opens on a PIN tablet, with the PIN session's
 * client (`TabletErpContext`), for a session that holds `inventory.read`.
 */
export default function ErpModule(props: ModuleScreenProps) {
  const admin = useAdmin();
  const tablet = useTabletErp();
  const stock = useMemo<StockAccess | null>(() => {
    if (admin !== null) {
      return {
        api: admin.api,
        locations: admin.locations,
        onExpired: admin.onExpired,
        canSeeMovements: roleHasPermission(admin.role, 'costing.read'),
      };
    }
    if (tablet !== null && canOpenStock(tablet.permissions)) {
      return {
        api: tablet.api,
        locations: [tablet.location],
        // `sessionApi` already locked the tablet with the server's words.
        onExpired: noop,
        canSeeMovements: canSeeMovements(tablet.permissions),
      };
    }
    return null;
  }, [admin, tablet]);
  const built: Record<string, ReactNode> = {};
  if (admin !== null && props.moduleId === 'costing') {
    built.dishes = <DishCosting admin={admin} />;
  }
  if (admin !== null && props.moduleId === 'finance') {
    const canOpenExpenses = props.sections.some((s) => s.id === 'expenses');
    built.summary = (
      <div className="finance-windows">
        <FinanceSummary
          admin={admin}
          onOpenExpenses={
            canOpenExpenses && props.onSection ? () => props.onSection?.('expenses') : undefined
          }
          onNewExpense={
            canOpenExpenses && props.onSection && canRecordExpense(admin.role)
              ? () => {
                  askNewExpense();
                  props.onSection?.('expenses');
                }
              : undefined
          }
        />
      </div>
    );
    built.expenses = (
      <div className="finance-windows">
        <ExpensesHome admin={admin} />
      </div>
    );
  }
  if (stock !== null && props.moduleId === 'inventory') {
    built.stock = <StockScreen access={stock} />;
  }
  return (
    <ModulePlaceholder
      {...props}
      glass
      built={built}
      untitled={['summary', 'dishes']}
      bare={['costing']}
    />
  );
}
