import type { ChartUnit } from '../periods';
import type { Group } from './sales';

/** Mexican Spanish texts of Reportes and its Ventas (#2062). */
export const SALES_ES = {
  sections: { label: 'Secciones de Reportes', sales: 'Ventas', shifts: 'Cortes' },
  place: 'Sucursal',
  sales: 'Ventas',
  withTax: 'con IVA',
  tickets: 'Cuentas',
  average: 'Ticket promedio',
  chart: (name: string, unit: ChartUnit) =>
    `${name} por ${{ day: 'día', week: 'semana', month: 'mes' }[unit]}`,
  point: (day: string, value: string) => `${day}: ${value}`,
  before: (value: string) => `antes ${value}`,
  by: 'Ventas por',
  groups: {
    hour: 'Hora',
    item: 'Platillo',
    staff: 'Mesero',
    payment_method: 'Forma de pago',
  } satisfies Record<Group, string>,
  units: { day: 'Día', week: 'Semana', month: 'Mes' } satisfies Record<ChartUnit, string>,
  dishes: 'Vendidos',
  total: 'Total',
  tips: 'Propina',
  empty: 'Sin ventas en estas fechas',
  tooLong: (days: number) => `Se pueden ver hasta ${days} días`,
  tooLongBy: (group: Group, days: number) =>
    `Por ${{ hour: 'hora', item: 'platillo', staff: 'mesero', payment_method: 'forma de pago' }[group]} se pueden ver hasta ${days} días`,
  tooLongBefore: (days: number) => `Se pueden comparar hasta ${days} días`,
  loading: 'Cargando las ventas…',
  error: 'No pudimos cargar las ventas.',
  errorBefore: 'No pudimos cargar la comparación',
  retry: 'Intentar de nuevo',
} as const;
