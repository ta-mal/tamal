import type { ModuleDefinition, ModuleId } from './types';

/** Each family's code is one file, downloaded the first time one of its modules opens. */
const pos = () => import('./pos');
const erp = () => import('./erp');
const admin = () => import('./admin');

/**
 * Every module of the app, in the order the navigation shows them.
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
      { id: 'ingredients', anyOf: ['inventory.read'], icon: 'box' },
      { id: 'counts', anyOf: ['inventory.count'], icon: 'box' },
      // Listing waste is a read. Recording it (`inventory.waste`) is an action, offered where
      // it happens: here for the kitchen, inside the POS for a cashier.
      { id: 'waste', anyOf: ['inventory.read'], icon: 'box' },
      { id: 'production', anyOf: ['inventory.read'], icon: 'box' },
    ],
    load: erp,
  },
  {
    id: 'purchasing',
    group: 'erp',
    icon: 'cart',
    navigation: 'module',
    sections: [
      { id: 'purchases', anyOf: ['purchasing.read'], icon: 'cart' },
      { id: 'suppliers', anyOf: ['purchasing.read'], icon: 'cart' },
      { id: 'reorder', anyOf: ['purchasing.read'], icon: 'cart' },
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
    id: 'finance',
    group: 'erp',
    icon: 'cash',
    navigation: 'module',
    railSections: true,
    sections: [
      { id: 'summary', anyOf: ['finance.read'], icon: 'cash' },
      { id: 'expenses', anyOf: ['finance.read'], icon: 'cash' },
    ],
    load: erp,
  },
  {
    id: 'alerts',
    group: 'erp',
    icon: 'bell',
    navigation: 'module',
    sections: [{ id: 'inbox', anyOf: ['alerts.read'], icon: 'bell' }],
    load: erp,
  },
  {
    id: 'catalog',
    group: 'admin',
    icon: 'book',
    navigation: 'module',
    // Everyone who sells holds `catalog.read` (the POS reads the menu), so reading alone does
    // not open the editor: changing the menu does.
    sections: [
      { id: 'menu', anyOf: ['catalog.write'], icon: 'book' },
      { id: 'floor', anyOf: ['catalog.write'], icon: 'book' },
      { id: 'stations', anyOf: ['catalog.write'], icon: 'book' },
    ],
    load: admin,
  },
  {
    id: 'staff',
    group: 'admin',
    icon: 'users',
    navigation: 'module',
    sections: [{ id: 'people', anyOf: ['staff.manage'], icon: 'users' }],
    load: admin,
  },
  {
    id: 'devices',
    group: 'admin',
    icon: 'tablet',
    navigation: 'module',
    sections: [{ id: 'paired', anyOf: ['devices.manage'], icon: 'tablet' }],
    load: admin,
  },
  {
    id: 'settings',
    group: 'admin',
    icon: 'sliders',
    navigation: 'module',
    sections: [{ id: 'restaurant', anyOf: ['settings.manage'], icon: 'sliders' }],
    load: admin,
  },
  {
    // The printers belong to the tablet, and a PIN session never holds `devices.manage`, so they
    // are a place of the POS family for whoever may void (a manager's authority): the contract
    // has no printer permission. Last in the list so the phone's bar keeps its places (#167).
    id: 'printers',
    group: 'pos',
    icon: 'printer',
    navigation: 'sections',
    sections: [{ id: 'list', anyOf: ['pos.void'], icon: 'printer' }],
    load: pos,
  },
  {
    // TM-1407: the kitchen's own screen, for the web pilot: the tickets sent to a station and a
    // "Listo" tap. Whoever holds `pos.kitchen` (a cook with their own PIN, TM-1441) may clear a
    // ticket. Last, so the phone's bar keeps its places.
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
