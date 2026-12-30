import { ROLE_PERMISSIONS, ROLES, type Role } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { S } from '../strings';
import { destinationsFor, posOnly } from './access';

/**
 * TM-2054: the navigation was split in two sides and pages changed place. This was written before
 * that, against the screens and not their places: moving one never gives it to a role or takes it
 * away. Names are the screens' own (`S.modules`, each section's label).
 */
const screens = (held: Parameters<typeof destinationsFor>[0]) =>
  destinationsFor(held)
    .flatMap((d) => d.sections.map((s) => S.modules[d.module.id].sections[s.id]?.label))
    .sort();

const seen = (role: Role) => screens(ROLE_PERMISSIONS[role]);

const ACCOUNT: Record<Role, string[]> = {
  owner: [
    'Ajustes del restaurante',
    'Avisos',
    'Caja',
    'Cocina',
    'Compras recibidas',
    'Conteos',
    'Costo por platillo',
    'Equipo',
    'Estaciones',
    'Gastos y nómina',
    'Impresoras',
    'Insumos',
    'Mesas',
    'Mi turno',
    'Pedidos',
    'Platillos y modificadores',
    'Precios de insumos',
    'Recetas',
    'Resumen',
    'Salón y mesas',
    'Tablets vinculadas',
    'Turnos de caja',
    'Ventas',
    'Ventas de hoy',
  ],
  admin: [
    'Ajustes del restaurante',
    'Avisos',
    'Caja',
    'Cocina',
    'Compras recibidas',
    'Conteos',
    'Costo por platillo',
    'Equipo',
    'Estaciones',
    'Gastos y nómina',
    'Impresoras',
    'Insumos',
    'Mesas',
    'Mi turno',
    'Pedidos',
    'Platillos y modificadores',
    'Precios de insumos',
    'Recetas',
    'Resumen',
    'Salón y mesas',
    'Tablets vinculadas',
    'Turnos de caja',
    'Ventas',
    'Ventas de hoy',
  ],
  manager: [
    'Avisos',
    'Caja',
    'Cocina',
    'Compras recibidas',
    'Conteos',
    'Costo por platillo',
    'Equipo',
    'Estaciones',
    'Impresoras',
    'Insumos',
    'Mesas',
    'Mi turno',
    'Pedidos',
    'Platillos y modificadores',
    'Precios de insumos',
    'Recetas',
    'Salón y mesas',
    'Tablets vinculadas',
    'Turnos de caja',
    'Ventas',
    'Ventas de hoy',
  ],
  cashier: ['Caja', 'Cocina', 'Mesas', 'Mi turno'],
  waiter: ['Cocina', 'Mesas', 'Mi turno'],
  kitchen: ['Cocina', 'Insumos'],
  support: [
    'Avisos',
    'Compras recibidas',
    'Costo por platillo',
    'Insumos',
    'Pedidos',
    'Precios de insumos',
    'Recetas',
    'Turnos de caja',
    'Ventas',
  ],
};

/** On a tablet, before the server answers for the PIN. */
const TABLET: Record<Role, string[]> = {
  owner: ['Caja', 'Cocina', 'Impresoras', 'Mesas', 'Mi turno', 'Ventas de hoy'],
  admin: ['Caja', 'Cocina', 'Impresoras', 'Mesas', 'Mi turno', 'Ventas de hoy'],
  manager: ['Caja', 'Cocina', 'Impresoras', 'Mesas', 'Mi turno', 'Ventas de hoy'],
  cashier: ['Caja', 'Cocina', 'Mesas', 'Mi turno'],
  waiter: ['Cocina', 'Mesas', 'Mi turno'],
  kitchen: ['Cocina'],
  support: [],
};

describe('who sees which screen', () => {
  it.each(ROLES)('%s', (role) => {
    expect(seen(role)).toEqual(ACCOUNT[role]);
    expect(screens(posOnly(ROLE_PERMISSIONS[role]))).toEqual(TABLET[role]);
  });
});
