import type { Alert, DecimalString } from '@tamal/api-client';
import { pesos } from '../costing/costing';
import { businessDay } from '../finance/businessDay';
import { big, bigCost, haveAndLeast, micro, savedMargin, shortDay } from '../inventory/rules';
import type { Asked } from '../inventory/ask';
import { ALERTS_ES as T } from './alertsStrings';

type Unit = Parameters<typeof big>[0];

/** `Alert.data`, by kind (03-api-contract.md section 6). */
interface Data {
  low_stock: {
    name: string;
    base_unit: Unit;
    on_hand: string;
    min_qty: string;
    /** TM-2289: the dishes that use it; the database does not send it yet, so it may be missing. */
    // TODO: #2294 the database (`app.alert_problems`) sends `dishes` for a low_stock too
    dishes?: { menu_item_id: string; name: string }[];
  };
  price_increase: {
    name: string;
    base_unit: Unit;
    old_unit_price: string;
    new_unit_price: string;
    change_pct: string;
    dishes: { menu_item_id: string; name: string }[];
  };
  inventory_variance: {
    closed_at: string;
    missing_value: number;
    missing: { ingredient_id: string; name: string; value: number }[];
  };
  margin_breach: {
    name: string;
    food_cost_pct: DecimalString;
    target_food_cost_pct: DecimalString;
    suggested_price: number | null;
  };
  /** #1998: `difference` in centavos, below 0 when the drawer was short. */
  cash_difference: {
    shift_id: string;
    business_date: string;
    closed_at: string;
    staff_id: string;
    staff_name: string;
    counted_cash: number;
    expected_cash: number;
    difference: number;
    note: string | null;
  };
}

export interface Told {
  title: string;
  /** What happened, with its figure. */
  lead: string;
  /** Why it matters, or what to do. */
  more: string;
  /** In the panel: the dishes that use it, or what was missing. */
  list: { title: string; rows: { id: string; name: string; money: string | null }[] } | null;
}

/** The words of an alert, from its figures. */
export function tell(alert: Alert): Told {
  const data = alert.data as unknown;
  if (alert.kind === 'low_stock') {
    const d = data as Data['low_stock'];
    const lead = T.poco(
      ...haveAndLeast(micro(d.on_hand) ?? 0n, micro(d.min_qty) ?? 0n, d.base_unit),
    );
    const dishes = d.dishes ?? [];
    return {
      title: d.name,
      lead,
      more: '',
      list:
        dishes.length === 0
          ? null
          : {
              title: T.platillosTitulo,
              rows: dishes.map((x) => ({ id: x.menu_item_id, name: x.name, money: null })),
            },
    };
  }
  if (alert.kind === 'price_increase') {
    const d = data as Data['price_increase'];
    const [was, now] = [d.old_unit_price, d.new_unit_price].map((c) => bigCost(c, d.base_unit));
    const pct = String(Math.round(Number(d.change_pct)));
    return {
      title: d.name,
      lead: T.precio(was ?? '', now ?? '', big(d.base_unit), pct),
      more: d.dishes.length === 0 ? '' : T.platillos(d.dishes.map((x) => x.name)),
      list:
        d.dishes.length === 0
          ? null
          : {
              title: T.platillosTitulo,
              rows: d.dishes.map((x) => ({ id: x.menu_item_id, name: x.name, money: null })),
            },
    };
  }
  if (alert.kind === 'inventory_variance') {
    const d = data as Data['inventory_variance'];
    return {
      title: T.conteo(shortDay(businessDay(d.closed_at))),
      lead: T.faltaron(pesos(d.missing_value), d.missing[0]?.name ?? ''),
      more: '',
      list: {
        title: T.faltantes,
        rows: d.missing.map((x) => ({ id: x.ingredient_id, name: x.name, money: pesos(x.value) })),
      },
    };
  }
  if (alert.kind === 'cash_difference') {
    const d = data as Data['cash_difference'];
    const note = d.note?.trim() ?? '';
    return {
      title: T.cajaDe(d.staff_name),
      lead: T.cajaDiferencia(pesos(Math.abs(d.difference)), d.difference > 0, note || null),
      more: '',
      list: null,
    };
  }
  const d = data as Data['margin_breach'];
  const margin = savedMargin({ ...d, over_target: true });
  return {
    title: d.name,
    lead: T.margen(margin?.pct ?? '', margin?.goal ?? ''),
    more: d.suggested_price === null ? '' : T.conPrecio(pesos(d.suggested_price)),
    list: null,
  };
}

/**
 * TM-2289 (proposed, recommended default "agotar-desde-alerta"): the dishes a "Queda poco" alert
 * says use the ingredient, for "Agotar platillos con ...". None for any other kind of alert, and
 * none from a server that does not send the list yet.
 */
export function dishesOf(alert: Alert): { id: string; name: string }[] {
  if (alert.kind !== 'low_stock') return [];
  const { dishes = [] } = alert.data as unknown as Data['low_stock'];
  return dishes.map((x) => ({ id: x.menu_item_id, name: x.name }));
}

const ORDER: readonly Alert['kind'][] = [
  'cash_difference',
  'inventory_variance',
  'price_increase',
  'low_stock',
  'margin_breach',
];

/** The ones of a branch (a price is every branch's), the counts and prices first. */
export const alertsAt = (all: readonly Alert[], place: string): Alert[] =>
  all
    .filter((a) => a.status !== 'resolved' && (a.location_id === null || a.location_id === place))
    .sort(
      (a, b) =>
        ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
        tell(a).title.localeCompare(tell(b).title, 'es-MX'),
    );

export const pendingIn = (all: readonly Alert[]): number =>
  all.filter((a) => a.status === 'open').length;

/** What its button opens in Inventario. */
export const opens = (alert: Alert, place: string): Asked => ({
  tab:
    alert.kind === 'inventory_variance'
      ? 'counts'
      : alert.kind === 'margin_breach'
        ? 'recipes'
        : 'stock',
  id: alert.subject_id,
  place: alert.location_id ?? place,
});
