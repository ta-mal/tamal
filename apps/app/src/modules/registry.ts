import type { ModuleDefinition, ModuleId } from './types';

/**
 * Every module of the app, in the order the navigation shows them.
 *
 * To add a module: add its id to `ModuleId` (types.ts), an entry here, its texts in
 * `strings.ts` and a folder with an `index.tsx`. To add a screen to a module: add a section
 * here, or a route inside the module's own `index.tsx` (docs/tamal/05-app-shell.md).
 *
 * The permissions are the contract's (`Permission` of `@tamal/api-client`): TypeScript refuses
 * a name the contract does not have, and the tests check each role against the contract's own
 * role table.
 */
export const MODULES: readonly ModuleDefinition[] = [
  {
    id: 'pos',
    group: 'pos',
    path: 'venta',
    icon: 'tables',
    navigation: 'sections',
    sections: [
      { id: 'floor', path: 'mesas', anyOf: ['pos.sell'], icon: 'tables' },
      { id: 'cash', path: 'caja', anyOf: ['pos.shift', 'pos.cash_movement'], icon: 'drawer' },
    ],
    load: () => import('./pos'),
  },
  {
    id: 'reports',
    group: 'erp',
    path: 'reportes',
    icon: 'chart',
    navigation: 'module',
    sections: [
      { id: 'sales', path: 'ventas', anyOf: ['reports.read'], icon: 'chart' },
      { id: 'orders', path: 'pedidos', anyOf: ['reports.read'], icon: 'receipt' },
      { id: 'shifts', path: 'turnos', anyOf: ['reports.read'], icon: 'drawer' },
    ],
    load: () => import('./reports'),
  },
  {
    id: 'inventory',
    group: 'erp',
    path: 'inventario',
    icon: 'box',
    navigation: 'module',
    sections: [
      { id: 'stock', path: 'existencias', anyOf: ['inventory.read'], icon: 'box' },
      { id: 'ingredients', path: 'insumos', anyOf: ['inventory.read'], icon: 'list' },
      { id: 'counts', path: 'conteos', anyOf: ['inventory.count'], icon: 'clipboard' },
      // Listing waste is a read. Recording it (`inventory.waste`) is an action, offered where
      // it happens: here for the kitchen, inside the POS for a cashier.
      { id: 'waste', path: 'merma', anyOf: ['inventory.read'], icon: 'trash' },
      { id: 'production', path: 'produccion', anyOf: ['inventory.read'], icon: 'pot' },
    ],
    load: () => import('./inventory'),
  },
  {
    id: 'purchasing',
    group: 'erp',
    path: 'compras',
    icon: 'cart',
    navigation: 'module',
    sections: [
      { id: 'purchases', path: 'recibidas', anyOf: ['purchasing.read'], icon: 'cart' },
      { id: 'suppliers', path: 'proveedores', anyOf: ['purchasing.read'], icon: 'truck' },
      { id: 'reorder', path: 'que-pedir', anyOf: ['purchasing.read'], icon: 'list' },
    ],
    load: () => import('./purchasing'),
  },
  {
    id: 'costing',
    group: 'erp',
    path: 'costos',
    icon: 'percent',
    navigation: 'module',
    sections: [
      { id: 'dishes', path: 'platillos', anyOf: ['costing.read'], icon: 'percent' },
      { id: 'prices', path: 'precios', anyOf: ['costing.read'], icon: 'chart' },
    ],
    load: () => import('./costing'),
  },
  {
    id: 'finance',
    group: 'erp',
    path: 'finanzas',
    icon: 'cash',
    navigation: 'module',
    sections: [
      { id: 'summary', path: 'resumen', anyOf: ['finance.read'], icon: 'chart' },
      { id: 'income', path: 'resultados', anyOf: ['finance.read'], icon: 'receipt' },
      { id: 'expenses', path: 'gastos', anyOf: ['finance.read'], icon: 'cash' },
      { id: 'payroll', path: 'nomina', anyOf: ['finance.read'], icon: 'users' },
    ],
    load: () => import('./finance'),
  },
  {
    id: 'alerts',
    group: 'erp',
    path: 'alertas',
    icon: 'bell',
    navigation: 'module',
    sections: [{ id: 'inbox', path: 'recientes', anyOf: ['alerts.read'], icon: 'bell' }],
    load: () => import('./alerts'),
  },
  {
    id: 'catalog',
    group: 'admin',
    path: 'menu',
    icon: 'book',
    navigation: 'module',
    // Everyone who sells holds `catalog.read` (the POS reads the menu), so reading alone does
    // not open the editor: changing the menu does.
    sections: [
      { id: 'menu', path: 'platillos', anyOf: ['catalog.write'], icon: 'book' },
      { id: 'floor', path: 'salon', anyOf: ['catalog.write'], icon: 'tables' },
      { id: 'stations', path: 'estaciones', anyOf: ['catalog.write'], icon: 'pot' },
    ],
    load: () => import('./catalog'),
  },
  {
    id: 'staff',
    group: 'admin',
    path: 'personal',
    icon: 'users',
    navigation: 'module',
    sections: [{ id: 'people', path: 'equipo', anyOf: ['staff.manage'], icon: 'users' }],
    load: () => import('./staff'),
  },
  {
    id: 'devices',
    group: 'admin',
    path: 'dispositivos',
    icon: 'tablet',
    navigation: 'module',
    sections: [
      { id: 'paired', path: 'vinculados', anyOf: ['devices.manage'], icon: 'tablet' },
      { id: 'printers', path: 'impresoras', anyOf: ['devices.manage'], icon: 'printer' },
    ],
    load: () => import('./devices'),
  },
  {
    id: 'settings',
    group: 'admin',
    path: 'ajustes',
    icon: 'sliders',
    navigation: 'module',
    sections: [
      { id: 'restaurant', path: 'restaurante', anyOf: ['settings.manage'], icon: 'sliders' },
      { id: 'locations', path: 'sucursales', anyOf: ['settings.manage'], icon: 'pin' },
    ],
    load: () => import('./settings'),
  },
];

export function moduleById(id: ModuleId): ModuleDefinition {
  const module = MODULES.find((candidate) => candidate.id === id);
  if (module === undefined) throw new Error(`No module is registered as "${id}".`);
  return module;
}
