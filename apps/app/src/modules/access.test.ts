import { PERMISSIONS, type Role, ROLE_PERMISSIONS, ROLES } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { S } from '../strings';
import {
  destinationsFor,
  groupDestinations,
  landingFor,
  posOnly,
  visibleModules,
  visibleSections,
} from './access';
import { moduleById, MODULES } from './registry';

/**
 * What each role of the contract sees. The left side is the product decision, written out;
 * the right side is worked out from the contract's own role table (`ROLE_PERMISSIONS`), so a
 * change to the contract or to the registry that moves a module shows up here.
 */
const EVERYTHING = [
  'pos.floor',
  'pos.cash',
  'pos.mine',
  'reports',
  'inventory',
  'purchasing',
  'costing',
  'finance',
  'alerts',
  'catalog',
  'staff',
  'devices',
  'settings',
  // #1757: who may reopen reads the day's sales; after the admin areas, so the phone bar keeps
  // its places
  'today.screen',
  'printers.list',
  'kitchen.screen',
];

const NAVIGATION: Record<Role, string[]> = {
  owner: EVERYTHING,
  admin: EVERYTHING,
  // Runs the floor and the storeroom, but does not see profit or change settings.
  manager: EVERYTHING.filter((key) => key !== 'finance' && key !== 'settings'),
  cashier: ['pos.floor', 'pos.cash', 'pos.mine', 'kitchen.screen'],
  waiter: ['pos.floor', 'pos.mine', 'kitchen.screen'],
  kitchen: ['inventory', 'kitchen.screen'],
  // Tamal staff helping a restaurant: reads, never sells and never changes.
  support: ['reports', 'inventory', 'purchasing', 'costing', 'alerts'],
};

const keys = (held: readonly (typeof PERMISSIONS)[number][]) =>
  destinationsFor(held).map((destination) => destination.key);

describe('what each role sees', () => {
  it.each(ROLES)('%s sees exactly its navigation', (role) => {
    expect(keys(ROLE_PERMISSIONS[role])).toEqual(NAVIGATION[role]);
  });

  it('covers every role of the contract', () => {
    expect(Object.keys(NAVIGATION).sort()).toEqual([...ROLES].sort());
  });

  it('the demo waiter sees only the POS; the demo owner sees POS, ERP and admin', () => {
    const groups = (role: Role) => [
      ...new Set(visibleModules(ROLE_PERMISSIONS[role]).map((module) => module.group)),
    ];
    expect(groups('waiter')).toEqual(['pos']);
    expect(groups('owner')).toEqual(['pos', 'erp', 'admin']);
  });

  it('someone with no permissions sees nothing', () => {
    expect(destinationsFor([])).toEqual([]);
  });

  it('holding one permission of a section is enough', () => {
    // The cash section opens for the shift or for cash movements.
    expect(keys(['pos.cash_movement'])).toEqual(['pos.cash']);
    expect(keys(['pos.shift'])).toEqual(['pos.cash']);
  });

  it('reading the menu, which everyone who sells can, does not open the menu editor', () => {
    expect(keys(['catalog.read'])).toEqual([]);
    expect(keys(['catalog.write'])).toEqual(['catalog']);
  });

  it('a cashier records waste from the POS: waste alone does not open the inventory', () => {
    expect(keys(['inventory.waste'])).toEqual([]);
  });

  it('inside a module, a person only gets the sections their permissions open', () => {
    const inventory = moduleById('inventory');
    const sections = (role: Role) =>
      visibleSections(inventory, ROLE_PERMISSIONS[role]).map((section) => section.id);
    expect(sections('kitchen')).toEqual(['stock']);
    // Recipes carry costs.
    expect(sections('support')).toEqual(['stock', 'recipes']);
    // Counts carry what was expected and its money: never the person counting.
    expect(sections('manager')).toEqual(['stock', 'recipes', 'counts']);
  });

  it('a POS entry carries its one section; a module entry carries the sections it opens', () => {
    const [floor, cash, mine, reports] = destinationsFor(ROLE_PERMISSIONS.owner);
    expect(floor?.sections.map((s) => s.id)).toEqual(['floor']);
    expect(cash?.sections.map((s) => s.id)).toEqual(['cash']);
    expect(mine?.sections.map((s) => s.id)).toEqual(['mine']);
    expect(reports?.sections.map((s) => s.id)).toEqual(['sales', 'orders', 'shifts']);
  });
});

describe('a cook (TM-1441)', () => {
  it('holds no permission that sells, takes money, voids or opens the drawer', () => {
    const held = ROLE_PERMISSIONS.kitchen.filter((p) => p.startsWith('pos.'));
    // #1664: and marks a dish agotado from Cocina (`pos.sold_out`), nothing that sells.
    expect(held).toEqual(['pos.kitchen', 'pos.sold_out']);
  });

  it('lands on Cocina, the first place of the POS, not on the stock screens', () => {
    expect(landingFor(destinationsFor(ROLE_PERMISSIONS.kitchen))).toBe('kitchen.screen');
  });

  it('a waiter and a manager still land on the tables', () => {
    expect(landingFor(destinationsFor(ROLE_PERMISSIONS.waiter))).toBe('pos.floor');
    expect(landingFor(destinationsFor(ROLE_PERMISSIONS.manager))).toBe('pos.floor');
  });

  it('a person with no POS place has no preferred landing', () => {
    expect(landingFor(destinationsFor(ROLE_PERMISSIONS.support))).toBeUndefined();
  });
});

describe('a tablet before the server answers', () => {
  it('keeps only what opens the POS, which works without the server', () => {
    expect(posOnly(ROLE_PERMISSIONS.manager).every((p) => p.startsWith('pos.'))).toBe(true);
    expect(keys(posOnly(ROLE_PERMISSIONS.manager))).toEqual([
      'pos.floor',
      'pos.cash',
      'pos.mine',
      'today.screen',
      'printers.list',
      'kitchen.screen',
    ]);
    expect(keys(posOnly(ROLE_PERMISSIONS.waiter))).toEqual([
      'pos.floor',
      'pos.mine',
      'kitchen.screen',
    ]);
  });

  it('shows nothing of the back office, so a PIN never shows more than the server allows', () => {
    // A cook has the Cocina screen from the tablet's own list, and nothing that sells (TM-1441).
    expect(keys(posOnly(ROLE_PERMISSIONS.kitchen))).toEqual(['kitchen.screen']);
    expect(keys(posOnly(ROLE_PERMISSIONS.owner))).not.toContain('costing');
    expect(keys(posOnly(ROLE_PERMISSIONS.owner))).not.toContain('devices');
  });
});

describe('a PIN session, once the server answers', () => {
  // Copied from `tamal_contracts.permissions` (PIN_SESSION_EXCLUDED_PERMISSIONS and
  // PIN_SESSION_HELD_WRITES): the TypeScript client does not export them. If the contract adds
  // one, this copy is behind, never ahead: the server still answers with the shorter list.
  const NOT_ON_A_PIN: readonly string[] = [
    'staff.manage',
    'devices.manage',
    'settings.manage',
    'finance.read',
    'finance.write',
    'sales.review',
    'costing.read',
    'purchasing.read',
    'catalog.write',
    'inventory.write',
    'inventory.waste',
    'purchasing.write',
  ];
  const pin = (role: Role) => ROLE_PERMISSIONS[role].filter((p) => !NOT_ON_A_PIN.includes(p));

  it('never shows the admin areas, the finances, the costs or the purchases', () => {
    for (const role of ROLES) {
      const groups = new Set(destinationsFor(pin(role)).map((d) => d.group));
      expect(groups.has('admin'), role).toBe(false);
      expect(keys(pin(role)), role).not.toContain('finance');
      expect(keys(pin(role)), role).not.toContain('costing');
      expect(keys(pin(role)), role).not.toContain('purchasing'); // #648
    }
  });

  it('gives the manager the POS and the business areas a PIN may read', () => {
    expect(keys(pin('manager'))).toEqual([
      'pos.floor',
      'pos.cash',
      'pos.mine',
      'reports',
      'inventory',
      'alerts',
      'today.screen',
      'printers.list',
      'kitchen.screen',
    ]);
  });
});

describe('the registry', () => {
  it('has no two modules with the same id', () => {
    const ids = MODULES.map((module) => module.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has at least one section per module, and no two with the same id', () => {
    for (const module of MODULES) {
      const ids = module.sections.map((section) => section.id);
      expect(module.sections.length, module.id).toBeGreaterThan(0);
      expect(new Set(ids).size, module.id).toBe(ids.length);
    }
  });

  it('asks only for permissions the contract has, and at least one per section', () => {
    for (const module of MODULES) {
      for (const section of module.sections) {
        expect(section.anyOf.length, `${module.id}.${section.id}`).toBeGreaterThan(0);
        for (const permission of section.anyOf) expect(PERMISSIONS).toContain(permission);
      }
    }
  });

  it('has a name and a description, in Spanish, for every module and every section', () => {
    for (const module of MODULES) {
      const text = S.modules[module.id];
      expect(text.label, module.id).not.toBe('');
      expect(text.description, module.id).not.toBe('');
      for (const section of module.sections) {
        const sectionText = text.sections[section.id];
        expect(sectionText?.label, `${module.id}.${section.id}`).toBeTruthy();
        expect(sectionText?.description, `${module.id}.${section.id}`).toBeTruthy();
      }
      // And no text left behind for a section that no longer exists.
      expect(Object.keys(text.sections).sort()).toEqual(module.sections.map((s) => s.id).sort());
    }
  });

  it('shows the POS first, so a person who sells starts in the POS', () => {
    expect(MODULES[0]?.id).toBe('pos');
  });

  it('loads each family of modules from its own file: pos, erp, admin', () => {
    const groups = new Set(MODULES.map((module) => module.group));
    expect([...groups]).toEqual(['pos', 'erp', 'admin']);
    for (const module of MODULES) expect(typeof module.load, module.id).toBe('function');
  });
});

describe('the rail groups (#1110)', () => {
  const groupsOf = (role: Role) =>
    groupDestinations(destinationsFor(ROLE_PERMISSIONS[role])).map(({ group, items }) => [
      group,
      items.map((d) => d.key),
    ]);

  it('an owner sees the three groups in the registry order, Finanzas inside Negocio', () => {
    const groups = groupsOf('owner');
    expect(groups.map(([group]) => group)).toEqual(['pos', 'erp', 'admin']);
    expect(groups[1]?.[1]).toEqual([
      'reports',
      'inventory',
      'purchasing',
      'costing',
      'finance',
      'alerts',
    ]);
  });

  it('a manager has no Finanzas or Ajustes', () => {
    const groups = Object.fromEntries(groupsOf('manager')) as Record<string, string[]>;
    expect(groups.erp).not.toContain('finance');
    expect(groups.admin).not.toContain('settings');
    expect(groups.admin).toEqual(['catalog', 'staff', 'devices']);
  });

  it('a cashier sees only Punto de venta: the empty groups are hidden', () => {
    expect(groupsOf('cashier')).toEqual([
      ['pos', ['pos.floor', 'pos.cash', 'pos.mine', 'kitchen.screen']],
    ]);
  });

  it('only Finanzas expands into its sections in the rail', () => {
    expect(MODULES.filter((m) => m.railSections).map((m) => m.id)).toEqual(['finance']);
  });
});
