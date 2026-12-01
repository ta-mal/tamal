import { PERMISSIONS, type Role, ROLE_PERMISSIONS, ROLES } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { paths } from '../app/paths';
import { es } from '../strings';
import { destinationsFor, homePath, visibleModules, visibleSections } from './access';
import { moduleById, MODULES } from './registry';

/**
 * What each role of the contract sees. The left side is the product decision, written out;
 * the right side is worked out from the contract's own role table (`ROLE_PERMISSIONS`), so a
 * change to the contract or to the registry that moves a module shows up here.
 */
const EVERYTHING = [
  'pos.floor',
  'pos.cash',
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
];

const NAVIGATION: Record<Role, string[]> = {
  owner: EVERYTHING,
  admin: EVERYTHING,
  // Runs the floor and the storeroom, but does not see profit or change settings.
  manager: EVERYTHING.filter((key) => key !== 'finance' && key !== 'settings'),
  cashier: ['pos.floor', 'pos.cash'],
  waiter: ['pos.floor'],
  kitchen: ['inventory'],
  // Tamal staff helping a restaurant: reads, never sells and never changes.
  support: ['reports', 'inventory', 'purchasing', 'costing', 'alerts'],
};

describe('what each role sees', () => {
  it.each(ROLES)('%s sees exactly its navigation', (role) => {
    const keys = destinationsFor(ROLE_PERMISSIONS[role]).map((destination) => destination.key);
    expect(keys).toEqual(NAVIGATION[role]);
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

  it('someone with no permissions sees nothing and has nowhere to start', () => {
    expect(destinationsFor([])).toEqual([]);
    expect(homePath([])).toBeNull();
  });

  it('holding one permission of a section is enough', () => {
    // The cash section opens for the shift or for cash movements.
    expect(destinationsFor(['pos.cash_movement']).map((d) => d.key)).toEqual(['pos.cash']);
    expect(destinationsFor(['pos.shift']).map((d) => d.key)).toEqual(['pos.cash']);
  });

  it('reading the menu, which everyone who sells can, does not open the menu editor', () => {
    expect(destinationsFor(['catalog.read'])).toEqual([]);
    expect(destinationsFor(['catalog.write']).map((d) => d.key)).toEqual(['catalog']);
  });

  it('a cashier records waste from the POS: waste alone does not open the inventory', () => {
    expect(destinationsFor(['inventory.waste'])).toEqual([]);
  });

  it('inside a module, a person only gets the sections their permissions open', () => {
    const inventory = moduleById('inventory');
    const sections = (role: Role) =>
      visibleSections(inventory, ROLE_PERMISSIONS[role]).map((section) => section.id);
    expect(sections('kitchen')).toEqual(['stock', 'ingredients', 'counts', 'waste', 'production']);
    // Support reads the storeroom but does not count it.
    expect(sections('support')).toEqual(['stock', 'ingredients', 'waste', 'production']);
  });
});

describe('where the app opens', () => {
  it('anyone who sells starts in the POS', () => {
    for (const role of ['owner', 'admin', 'manager', 'cashier', 'waiter'] as const) {
      expect(homePath(ROLE_PERMISSIONS[role])).toBe('/venta/mesas');
    }
  });

  it('the others start in their first module', () => {
    expect(homePath(ROLE_PERMISSIONS.kitchen)).toBe('/inventario');
    expect(homePath(ROLE_PERMISSIONS.support)).toBe('/reportes');
  });
});

describe('the registry', () => {
  it('has no two modules with the same id or address, and none on a reserved address', () => {
    const ids = MODULES.map((module) => module.id);
    const addresses = MODULES.map((module) => `/${module.path}`);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(addresses).size).toBe(addresses.length);
    for (const reserved of Object.values(paths)) expect(addresses).not.toContain(reserved);
  });

  it('has no two sections of a module with the same id or address', () => {
    for (const module of MODULES) {
      const ids = module.sections.map((section) => section.id);
      const addresses = module.sections.map((section) => section.path);
      expect(module.sections.length, module.id).toBeGreaterThan(0);
      expect(new Set(ids).size, module.id).toBe(ids.length);
      expect(new Set(addresses).size, module.id).toBe(addresses.length);
    }
  });

  it('writes addresses a person can type: lower case, no accents, no spaces', () => {
    for (const module of MODULES) {
      for (const part of [module.path, ...module.sections.map((section) => section.path)]) {
        expect(part).toMatch(/^[a-z]+(-[a-z]+)*$/);
      }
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
      const text = es.modules[module.id];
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

  it('shows the POS first, so a POS device opens in the POS', () => {
    expect(MODULES[0]?.id).toBe('pos');
  });
});
