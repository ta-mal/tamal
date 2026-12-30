import type { Ingredient, PurchaseOrder, PurchaseOrderLine } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { businessDay } from '../finance/businessDay';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import { dayText, Num } from '../inventory/kit';
import { type Bought, micro, qtyText, shownUnit } from '../inventory/rules';
import { HowMuch } from './HowMuch';
import { AlreadyCame } from './Loose';
import { type Arrival, arrivalOf, badArrival } from './orders';
import type { Came } from './purchases';
import { PURCHASING_ES } from './purchasingStrings';

const T = PURCHASING_ES.pedidos;
const G = PURCHASING_ES.agregar;

/** What was typed of a line. `of`: what was still to come of it when its price was typed. */
type Change = Partial<Arrival> & { of?: string };
/** What was typed of an order, by line: only what is not as it came written. */
export type Changes = Readonly<Record<string, Change>>;

/** Each line still to come with what is written of it. */
export function arrivals(
  order: PurchaseOrder,
  ingredients: readonly Ingredient[],
  changes: Changes = {},
) {
  if (order.status !== 'pending') return [];
  return order.lines
    .filter((line) => (micro(line.pending_base) ?? 0n) > 0n)
    .map((line) => {
      const own = ingredients.find((i) => i.id === line.ingredient_id);
      const goods: Bought = own ?? { base_unit: line.base_unit, purchase_units: [] };
      const start = arrivalOf(line, goods, own?.buys_with_iva ?? false);
      const typed = changes[line.id];
      // the quantity is the proposed one and it changed: the price was of other goods
      const repay =
        (typed?.paid ?? '') !== '' && typed?.qty === undefined && typed?.of !== line.pending_base;
      const now = { ...start, ...typed, ...(repay && { paid: '' }) };
      const touched = (Object.keys(start) as (keyof Arrival)[]).some((k) => now[k] !== start[k]);
      return { line, goods, now, touched, repay, bad: badArrival(now, goods) };
    });
}

/** One order: what was asked for and, while something is to come, what came of it. */
export function Arrivals({
  order,
  lines,
  invoiced,
  today,
  tried,
  receives,
  onChange,
  onBack,
}: {
  order: PurchaseOrder;
  lines: ReturnType<typeof arrivals>;
  invoiced: readonly Came[];
  today: string;
  tried: boolean;
  /** `purchasing.write`: without it the order is only read. */
  receives: boolean;
  onChange: (lineId: string, change: Change) => void;
  onBack: () => void;
}) {
  const own = new Set(order.deliveries.map((d) => d.purchase_id));
  const says = (line: PurchaseOrderLine) => {
    const came = micro(line.received_base) ?? 0n;
    return T.linea(
      PURCHASING_ES.unidad(line.qty, shownUnit(line.unit)),
      came > 0n ? qtyText(came, line.base_unit) : null,
    );
  };
  const open = new Map(lines.map((l) => [l.line.id, l]));
  return (
    <>
      <button type="button" className="buy-back" autoFocus onClick={onBack}>
        <Icon name="back" />
        {T.titulo}
      </button>
      <dl className="inv-facts">
        <div>
          <dt>{T.fecha}</dt>
          <dd>{dayText(businessDay(order.created_at), today)}</dd>
        </div>
        <div>
          <dt>{T.estado}</dt>
          <dd>{T.estados[order.status]}</dd>
        </div>
      </dl>
      <ul className="buy-rows" aria-label={PURCHASING_ES.a11y.insumos}>
        {order.lines.map((line) => {
          const it = receives ? open.get(line.id) : undefined;
          const name = line.ingredient_name;
          return (
            <li key={line.id}>
              <span>
                <b>{name}</b>
                <small>{says(line)}</small>
              </span>
              {it !== undefined && (
                <>
                  <HowMuch
                    name={name}
                    goods={it.goods}
                    value={it.now}
                    invalid={tried && it.bad.qty === true}
                    onChange={({ qty, unit }) => {
                      // with the price in sight: one left behind does not come back
                      onChange(line.id, { qty, unit, paid: it.now.paid });
                    }}
                  />
                  <span className="buy-paid">
                    <span className="inv-unit">
                      {G.pagaste} $
                      <Num
                        label={PURCHASING_ES.a11y.pagaste(name)}
                        places={2}
                        value={it.now.paid}
                        invalid={tried && it.bad.paid === true}
                        onValue={(paid) => {
                          onChange(line.id, { paid, of: line.pending_base });
                        }}
                      />
                    </span>
                    <label className="inv-check">
                      <input
                        type="checkbox"
                        aria-label={`${G.iva}, ${name}`}
                        checked={it.now.iva}
                        onChange={(e) => {
                          onChange(line.id, { iva: e.target.checked });
                        }}
                      />
                      <span>{G.iva}</span>
                    </label>
                  </span>
                  {tried && (it.bad.qty === true || it.bad.paid === true) && (
                    <p className="field-error" role="alert">
                      {it.bad.qty === true
                        ? INVENTORY_ES.errores.cantidad
                        : INVENTORY_ES.errores.total}
                    </p>
                  )}
                  <AlreadyCame
                    came={invoiced.filter(
                      (c) => c.ingredientId === line.ingredient_id && !own.has(c.purchase.id),
                    )}
                    item={{ unit: line.base_unit }}
                    today={today}
                  />
                </>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
