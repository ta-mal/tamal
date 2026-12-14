import type { MovementKind } from '@tamal/api-client';

/**
 * The words of the business screens (Mexican Spanish, tú). Part of `S.erp`. They live outside
 * `modules/erp/` on purpose: `strings.ts` loads them at start, and a module's own folder is only
 * downloaded when the module opens (the shell's lazy-loading tests watch that folder).
 */
export const ERP_ES = {
  stock: {
    intro: 'Lo que debería haber de cada insumo, según todo lo que entró y salió.',
    loading: 'Cargando las existencias…',
    loadError: 'No se pudieron cargar las existencias.',
    retry: 'Intentar de nuevo',
    noPlace: 'Tu cuenta no tiene sucursales. Pídele al dueño que te asigne una.',
    empty:
      'Todavía no hay existencias. Aparecen cuando registres un saldo inicial o una compra de un insumo.',
    emptyLow: 'Nada está bajo el mínimo. Todo lo que tiene mínimo está surtido.',
    total: 'Valor de lo que hay',
    filters: 'Qué existencias ver',
    filterAll: (n: number) => `Todo (${n})`,
    filterLow: (n: number) => `Bajo mínimo (${n})`,
    noArea: 'Sin almacén asignado',
    areaValue: (value: string) => `Valor: ${value}`,
    onHand: (qty: string) => `Hay ${qty}`,
    minimum: (qty: string) => `Mínimo ${qty}`,
    noMinimum: 'Sin mínimo',
    value: (value: string) => `Valor ${value}`,
    status: {
      ok: 'Bien',
      below_min: 'Bajo mínimo',
      negative: 'En negativo',
      no_level: 'Sin mínimo',
    },
    negativeHint:
      'Salió más de lo que se registró. Casi siempre es una compra que no se capturó, una receta con más cantidad de la real o un conteo pendiente.',
    movementsTitle: (name: string) => `Movimientos de ${name}`,
    movementsLoading: 'Cargando los movimientos…',
    movementsError: 'No se pudieron cargar los movimientos.',
    movementsEmpty: 'Este insumo todavía no tiene movimientos.',
    movementsNoAccess:
      'Los movimientos los ve quien tiene acceso a los costos. Pídele al dueño que los revise contigo.',
    movementsSum: (on: string) => `Todos suman ${on}.`,
    movementsMore: 'Ver movimientos anteriores',
    movementsShown: (shown: number, all: number) => `Mostrando ${shown} de ${all}.`,
    close: 'Cerrar',
    colWhen: 'Fecha',
    colWhat: 'Qué pasó',
    colQty: 'Cantidad',
    colValue: 'Valor',
    list: (area: string) => `Existencias de ${area}`,
    kind: {
      opening_balance: 'Saldo inicial',
      purchase: 'Compra',
      purchase_reversal: 'Compra cancelada',
      sale: 'Venta',
      sale_return: 'Venta devuelta',
      production_in: 'Producción (entra)',
      production_out: 'Producción (sale)',
      waste: 'Merma',
      count_adjustment: 'Ajuste por conteo',
      manual_adjustment: 'Ajuste manual',
    } satisfies Record<MovementKind, string>,
  },
} as const;
