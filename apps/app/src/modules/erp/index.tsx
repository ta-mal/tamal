import { type ReactNode, useMemo } from 'react';
import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { useAdmin } from '../admin/AdminContext';
import { AlertsHome } from './alerts/AlertsHome';
import { DishCosting } from './costing/DishCosting';
import { FinanceHome } from './finance/FinanceHome';
import { ReportsOnTablet } from './ReportsOnTablet';
import { ReportsHome } from './reports/ReportsHome';
import { InventoryHome } from './inventory/InventoryHome';
import { accessOf, type InventoryAccess } from './inventory/kit';
import { canOpenStock, canSeeMovements, useTabletErp } from '../../shell/tabletErp';
import { PastCortes } from '../pos/cash/PastCortes';
import { mayOpenPastCortes as canReadPastCortes } from '../pos/cash/pastCorteRules';

const noop = () => undefined;

/**
 * The business family (reports, inventory, costs, finance, alerts). The screens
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
    if (admin !== null) return accessOf(admin);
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
        canSpend: false,
      };
    }
    return null;
  }, [admin, tablet]);
  const built: Record<string, ReactNode> = {};
  if (admin !== null && props.moduleId === 'costing') {
    const costing = (
      <DishCosting admin={admin} section={props.section} onSection={props.onSection} />
    );
    built.dishes = costing;
    built.prices = costing;
  }
  if (admin !== null && props.moduleId === 'finance') {
    // one screen with its own tabs; the navigation only says which of its two sections is on
    const home = (
      <FinanceHome
        admin={admin}
        section={props.section}
        onSection={props.onSection}
        toModule={props.toModule}
      />
    );
    built.summary = home;
    built.expenses = home;
  }
  if (stock !== null && props.moduleId === 'inventory') {
    const home = (
      <InventoryHome
        access={stock}
        sections={props.sections}
        section={props.section}
        onSection={props.onSection}
      />
    );
    built.stock = home;
    built.recipes = home;
    built.counts = home;
  }
  if (admin !== null && props.moduleId === 'reports') {
    const home = <ReportsHome admin={admin} section={props.section} onSection={props.onSection} />;
    built.sales = home;
    built.shifts = home;
  }
  // #1859: on a PIN tablet Reportes says where the full reports will be and opens Ventas de hoy
  if (admin === null && tablet !== null && props.moduleId === 'reports') {
    const note = <ReportsOnTablet onToday={props.toModule?.('today')} />;
    for (const section of props.sections) built[section.id] = note;
  }
  // #2000 (proposed, "cortes-anteriores"): on a PIN tablet, Turnos de caja is Caja's "Cortes
  // anteriores" (the server decides whose: a manager's every closed shift of the location)
  // An account session keeps Reportes' own Turnos de caja (ReportsHome, #2216).
  const pinCortes =
    admin === null &&
    tablet !== null &&
    props.moduleId === 'reports' &&
    canReadPastCortes(tablet.permissions);
  if (pinCortes) {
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
        'expenses',
        'dishes',
        'prices',
        'stock',
        'recipes',
        'counts',
        'inbox',
        'sales',
        'shifts',
      ]}
      bare={[
        'costing',
        'finance',
        'inventory',
        'alerts',
        // TODO: #2022 a click-through test of Reportes > Turnos de caja on a PIN tablet
        // the section list stays when Turnos de caja holds the cortes (#2000)
        ...(pinCortes ? [] : ['reports' as const]),
      ]}
    />
  );
}
