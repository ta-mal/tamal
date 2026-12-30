import type { ModuleDefinition, ModuleId } from './types';

/** Each family's code is one file, downloaded the first time one of its modules opens. */
const pos = () => import('./pos');
const erp = () => import('./erp');
const admin = () => import('./admin');

/**
 * Every module of the app, in the order the navigation shows them: the office's places, then the
 * point of sale's. `settings` comes after `printers`, which are in both (`accountDestinations`).
 *
 * To add a module: add its id to `ModuleId` (types.ts), an entry here and its texts in
 * `strings.ts` (`S.modules`). To add a screen to a module: add a section here
 * (docs/tamal/05-app-shell.md).
 *
 * The permissions are the contract's (`Permission` of `@tamal/api-client`): TypeScript refuses
 * a name the contract does not have, and the tests check each role against the contract's own
 * role table. This only decides what the app shows; the API checks every call again.
 */
export const MODULES: readonly ModuleDefinition[] = [
  {
    id: 'finance',
    group: 'erp',
    icon: 'cash',
    navigation: 'module',
    sections: [
      { id: 'summary', anyOf: ['finance.read'], icon: 'cash' },
      { id: 'expenses', anyOf: ['finance.read'], icon: 'cash' },
    ],
    load: erp,
  },
  {
    id: 'reports',
    group: 'erp',
    icon: 'chart',
    navigation: 'module',
    sections: [
      { id: 'sales', anyOf: ['reports.read'], icon: 'chart' },
      { id: 'orders', anyOf: ['reports.read'], icon: 'chart' },
      { id: 'shifts', anyOf: ['reports.read'], icon: 'drawer' },
    ],
    load: erp,
  },
  {
    id: 'inventory',
    group: 'erp',
    icon: 'box',
    navigation: 'module',
    sections: [
      { id: 'stock', anyOf: ['inventory.read'], icon: 'box' },
      { id: 'recipes', anyOf: ['costing.read'], icon: 'percent' },
      // It reads the counts (`inventory.count`) and their money (`costing.read`): whoever writes
      // the inventory holds both, and a PIN session does not.
      { id: 'counts', anyOf: ['inventory.write'], icon: 'count' },
      { id: 'purchases', anyOf: ['purchasing.read'], icon: 'cart' },
    ],
    load: erp,
  },
  {
    id: 'costing',
    group: 'erp',
    icon: 'percent',
    navigation: 'module',
    sections: [
      { id: 'dishes', anyOf: ['costing.read'], icon: 'percent' },
      { id: 'prices', anyOf: ['costing.read'], icon: 'percent' },
    ],
    load: erp,
  },
  {
    id: 'catalog',
    group: 'admin',
    icon: 'book',
    navigation: 'module',
    more: 'phone',
    // Everyone who sells holds `catalog.read` (the POS reads the menu), so reading alone does
    // not open the editor: changing the menu does.
    sections: [{ id: 'menu', anyOf: ['catalog.write'], icon: 'book' }],
    load: admin,
  },
  {
    id: 'staff',
    group: 'admin',
    icon: 'users',
    navigation: 'module',
    more: 'phone',
    sections: [{ id: 'people', anyOf: ['staff.manage'], icon: 'users' }],
    load: admin,
  },
  {
    id: 'alerts',
    group: 'erp',
    icon: 'bell',
    navigation: 'module',
    more: true,
    sections: [{ id: 'inbox', anyOf: ['alerts.read'], icon: 'bell' }],
    load: erp,
  },
  {
    id: 'floor',
    group: 'admin',
    icon: 'tables',
    navigation: 'module',
    more: true,
    sections: [{ id: 'areas', anyOf: ['catalog.write'], icon: 'tables' }],
    load: admin,
  },
  {
    id: 'stations',
    group: 'admin',
    icon: 'flame',
    navigation: 'module',
    more: true,
    sections: [{ id: 'list', anyOf: ['catalog.write'], icon: 'flame' }],
    load: admin,
  },
  {
    id: 'devices',
    group: 'admin',
    icon: 'tablet',
    navigation: 'module',
    more: true,
    sections: [{ id: 'paired', anyOf: ['devices.manage'], icon: 'tablet' }],
    load: admin,
  },
  {
    id: 'pos',
    group: 'pos',
    icon: 'tables',
    navigation: 'sections',
    sections: [
      { id: 'floor', anyOf: ['pos.sell'], icon: 'tables' },
      { id: 'cash', anyOf: ['pos.shift', 'pos.cash_movement'], icon: 'drawer' },
      // #1245: a waiter's own shift, read-only: whoever may sell has one.
      { id: 'mine', anyOf: ['pos.sell'], icon: 'clock' },
    ],
    load: pos,
  },
  {
    // #1757 (proposed, "ventas-hoy"): a manager's sales of the day so far, a place of the POS
    // family beside Caja on the tablet's rail: for who may reopen (a manager, an owner or an
    // admin; never support, who sells nothing). The screen reads `GET /v1/reports/sales`, which
    // the server answers only to `reports.read`.
    id: 'today',
    group: 'pos',
    icon: 'chart',
    navigation: 'sections',
    sections: [{ id: 'screen', anyOf: ['pos.reopen'], icon: 'chart' }],
    load: pos,
  },
  {
    // The printers belong to the tablet, and a PIN session never holds `devices.manage`, so they
    // are a place of the POS family for whoever may void (a manager's authority): the contract
    // has no printer permission (#167). An account finds them in "Más" (`accountDestinations`).
    id: 'printers',
    group: 'pos',
    icon: 'printer',
    navigation: 'sections',
    more: true,
    sections: [{ id: 'list', anyOf: ['pos.void'], icon: 'printer' }],
    load: pos,
  },
  {
    id: 'settings',
    group: 'admin',
    icon: 'sliders',
    navigation: 'module',
    more: true,
    sections: [{ id: 'restaurant', anyOf: ['settings.manage'], icon: 'sliders' }],
    load: admin,
  },
  {
    // TM-1407: the kitchen's own screen, for the web pilot: the tickets sent to a station and a
    // "Listo" tap. Whoever holds `pos.kitchen` (a cook with their own PIN, TM-1441) may clear a
    // ticket.
    id: 'kitchen',
    group: 'pos',
    icon: 'clock',
    navigation: 'sections',
    sections: [{ id: 'screen', anyOf: ['pos.kitchen'], icon: 'clock' }],
    load: pos,
  },
];

export function moduleById(id: ModuleId): ModuleDefinition {
  const module = MODULES.find((candidate) => candidate.id === id);
  if (module === undefined) throw new Error(`No module is registered as "${id}".`);
  return module;
}
