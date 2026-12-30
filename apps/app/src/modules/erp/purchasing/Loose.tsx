import { Amount, Choose, dayText, Field, Num } from '../inventory/kit';
import { INVENTORY_ES as T } from '../inventory/inventoryStrings';
import {
  big,
  bigCost,
  boughtBy,
  haveText,
  type Item,
  netCost,
  qtyText,
  toBase,
  typedCents,
} from '../inventory/rules';
import { usual } from './orders';
import { type Came, originOf } from './purchases';

/** Goods with no order, as typed. */
export interface LooseGoods {
  id: string | null;
  qty: string;
  unit: string;
  paid: string;
  /** Null: as this ingredient was bought the last time. */
  iva: boolean | null;
}
export const NO_GOODS: LooseGoods = { id: null, qty: '', unit: '', paid: '', iva: null };

/** What is said of them; `base` and `cents` are null while they cannot be saved. */
export function looseSays(goods: LooseGoods, items: readonly Item[]) {
  const item = items.find((i) => i.id === goods.id) ?? null;
  const base = item === null ? null : toBase(item.ingredient, goods.qty, goods.unit);
  return {
    item,
    base: base !== null && base > 0n ? base : null,
    cents: typedCents(goods.paid),
    iva: goods.iva ?? item?.ingredient.buys_with_iva ?? false,
  };
}

/** Goods that came with no order: what, how much and what was paid. */
export function Loose({
  goods,
  items,
  invoiced,
  today,
  tried,
  onChange,
}: {
  goods: LooseGoods;
  items: readonly Item[];
  /** What invoices brought these days: a hint, there or not. */
  invoiced: readonly Came[];
  today: string;
  tried: boolean;
  onChange: (goods: LooseGoods) => void;
}) {
  const { item, base, cents, iva } = looseSays(goods, items);
  const was = item?.ingredient.current_cost;
  return (
    <>
      <Choose
        label={T.llego.insumo}
        find={T.llego.buscar}
        choices={items.map((i) => ({ ...i, detail: haveText(i.have, i.unit) }))}
        chosen={item}
        onPick={(id) => {
          const picked = items.find((i) => i.id === id);
          const unit = picked === undefined ? '' : usual(picked);
          onChange({ ...goods, id, unit, qty: '', iva: null });
        }}
        error={tried && item === null ? T.errores.insumo : undefined}
      />
      {item !== null && (
        <>
          <AlreadyCame
            came={invoiced.filter((c) => c.ingredientId === item.id)}
            today={today}
            item={item}
          />
          <Field
            label={T.llego.cantidad}
            error={tried && base === null ? T.errores.cantidad : undefined}
          >
            <Amount
              label={T.llego.cantidad}
              units={boughtBy(item.ingredient)}
              unit={goods.unit}
              onUnit={(unit) => {
                onChange({ ...goods, unit });
              }}
              value={goods.qty}
              onValue={(qty) => {
                onChange({ ...goods, qty });
              }}
              invalid={tried && base === null}
            />
          </Field>
          <Field
            label={T.llego.total}
            error={tried && cents === null ? T.errores.total : undefined}
          >
            <span className="inv-unit">
              $
              <Num
                label={T.llego.total}
                places={2}
                value={goods.paid}
                onValue={(paid) => {
                  onChange({ ...goods, paid });
                }}
                invalid={tried && cents === null}
              />
            </span>
          </Field>
          <label className="inv-check">
            <input
              type="checkbox"
              checked={iva}
              onChange={(e) => {
                onChange({ ...goods, iva: e.target.checked });
              }}
            />
            <span>
              <b>{T.llego.iva}</b>
              <small>{T.llego.ivaAyuda}</small>
            </span>
          </label>
          {base !== null && cents !== null && cents > 0 && (
            <p className="inv-result" role="status">
              <b>{T.llego.saleA(netCost(cents, iva, base, item.unit), big(item.unit))}</b>
              {was != null && <span>{T.llego.antes(bigCost(was, item.unit), big(item.unit))}</span>}
            </p>
          )}
        </>
      )}
    </>
  );
}

/** An invoice brought the same these days: typing it again would add it twice. */
export function AlreadyCame({
  came,
  item,
  today,
}: {
  came: readonly Came[];
  item: Pick<Item, 'unit'>;
  today: string;
}) {
  return came.map(({ purchase, qty }) => (
    <div key={purchase.id} className="inv-note" role="status">
      <b>{T.llego.yaEntro(qtyText(qty, item.unit))}</b>
      <p>
        {T.llego.yaEntroTexto(
          originOf(purchase),
          purchase.supplier_name ?? null,
          dayText(purchase.document_date, today).toLowerCase(),
        )}
      </p>
    </div>
  ));
}
