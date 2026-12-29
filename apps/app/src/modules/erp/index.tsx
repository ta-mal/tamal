import { type ReactNode, useMemo } from 'react';
import { roleHasPermission } from '@tamal/api-client';
import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { useAdmin } from '../admin/AdminContext';
import { AlertsHome } from './alerts/AlertsHome';
import { DishCosting } from './costing/DishCosting';
import { ExpensesHome } from './finance/expenses/ExpensesHome';
import { FinanceSummary } from './finance/FinanceSummary';
import { PurchasingHome } from './purchasing/PurchasingHome';
import { ReportsOnTablet } from './ReportsOnTablet';
import { InventoryHome } from './inventory/InventoryHome';
import type { InventoryAccess } from './inventory/kit';
import { askNewExpense, canRecordExpense } from './finance/expenses/expenses';
import { canOpenStock, canSeeMovements, useTabletErp } from '../../shell/tabletErp';
import { PastCortes } from '../pos/cash/PastCortes';
import { mayOpenPastCortes as canReadPastCortes } from '../pos/cash/pastCorteRules';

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
  const stock = useMemo<InventoryAccess | null>(() => {
    if (admin !== null) {
      return {
        api: admin.api,
        locations: admin.locations,
        onExpired: admin.onExpired,
        canSeeCosts: roleHasPermission(admin.role, 'costing.read'),
        canWrite: roleHasPermission(admin.role, 'inventory.write'),
        canWaste: roleHasPermission(admin.role, 'inventory.waste'),
        canReceive: roleHasPermission(admin.role, 'purchasing.write'),
        canOrder: roleHasPermission(admin.role, 'purchasing.read'),
      };
    }
    if (tablet !== null && canOpenStock(tablet.permissions)) {
      return {
        api: tablet.api,
        locations: [tablet.location],
        // `sessionApi` already locked the tablet with the server's words.
        onExpired: noop,
        canSeeCosts: canSeeMovements(tablet.permissions),
        // A PIN session only reads: the writes need an account's sign-in (#207).
        canWrite: false,
        canWaste: false,
        canReceive: false,
        canOrder: false,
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
        onInventory={props.toModule?.('inventory')}
        onAlerts={props.toModule?.('alerts')}
      />
    );
    built.expenses = <ExpensesHome admin={admin} />;
  }
  if (stock !== null && props.moduleId === 'inventory') {
    const home = <InventoryHome access={stock} sections={props.sections} />;
    built.stock = home;
    built.recipes = home;
    built.counts = home;
  }
  if (admin !== null && stock !== null && props.moduleId === 'purchasing') {
    built.purchases = (
      <PurchasingHome access={stock} canSpend={roleHasPermission(admin.role, 'finance.write')} />
    );
  }
  // #1859: on a PIN tablet Reportes says where the full reports will be and opens Ventas de hoy
  const reportsNote = admin === null && tablet !== null && props.moduleId === 'reports';
  if (reportsNote) {
    const note = <ReportsOnTablet onToday={props.toModule?.('today')} />;
    for (const section of props.sections) built[section.id] = note;
  }
  // #2000 (proposed, "cortes-anteriores"): on a PIN tablet, Turnos de caja is Caja's "Cortes
  // anteriores" (the server decides whose: a manager's every closed shift of the location)
  // TODO: #2022 the back office (an account session) lists them too, not the placeholder
  if (tablet !== null && props.moduleId === 'reports' && canReadPastCortes(tablet.permissions)) {
    built.shifts = <PastCortes />;
  }
  if (stock !== null && props.moduleId === 'alerts') {
    built.inbox = (
      <AlertsHome
        access={stock}
        canMark={admin !== null && admin.role !== 'support'}
        onInventory={props.toModule?.('inventory')}
      />
    );
  }
  return (
    <ModulePlaceholder
      {...props}
      glass
      built={built}
      untitled={[
        'summary',
        'dishes',
        'stock',
        'recipes',
        'counts',
        'purchases',
        'inbox',
        ...(reportsNote ? props.sections.map((s) => s.id) : []),
        ...(built.shifts !== undefined ? ['shifts'] : []),
      ]}
      bare={[
        'costing',
        'inventory',
        'purchasing',
        'alerts',
        // TODO: #2022 a click-through test of Reportes > Turnos de caja on a PIN tablet
        // the section list stays when Turnos de caja holds the cortes (#2000)
        ...(reportsNote && built.shifts === undefined ? ['reports' as const] : []),
      ]}
    />
  );
}
