import { useState } from 'react';
import { toast } from 'sonner';
import {
  type BaseUnit,
  decimal,
  type Ingredient,
  type IngredientUpdate,
  newIdempotencyKey,
  type StockMovement,
} from '@tamal/api-client';
import { useServerData } from '../../admin/kit';
import { useBusinessDate } from '../finance/businessDay';
import { INVENTORY_ES as T } from './inventoryStrings';
import { Field, FormSheet, type InventoryAccess, Loading, Mark, Num, Pick, useSave } from './kit';
import {
  baseCost,
  big,
  inBig,
  type Item,
  micro,
  per,
  plain,
  qtyText,
  shownCost,
  sortMovements,
  wire,
  withMinimum,
} from './rules';

const UNITS = Object.entries(T.insumo.unidades) as [BaseUnit, string][];
const KIND: Partial<Record<StockMovement['kind'], keyof typeof T.insumo.movimiento>> = {
  purchase: 'llego',
  purchase_reversal: 'llego',
  sale: 'venta',
  sale_return: 'venta',
  waste: 'merma',
}; // the rest are adjustments, as after a count

const DAY = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const before = (date: string, days: number) =>
  new Date(Date.parse(`${date}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
function dayText(date: string, today: string): string {
  if (date === today) return T.insumo.hoy;
  if (date === before(today, 1)) return T.insumo.ayer;
  return DAY.format(new Date(`${date}T12:00:00Z`)).replace('.', '');
}

/** As typed: costs and minimums in kg, L or pieces. */
interface Fields {
  name: string;
  unit: BaseUnit;
  cost: string;
  min: string;
  pct: string;
}

const LAST = 5;

/** The last movements of one ingredient. */
function Movements({
  access,
  place,
  item,
}: {
  access: InventoryAccess;
  place: string;
  item: Item;
}) {
  const { api, onExpired } = access;
  const today = useBusinessDate();
  const { data, failed, reload } = useServerData<StockMovement[]>(
    async () => {
      // The ledger has no "newest first": ask for a month, and for all of it only when that
      // is too short.
      const query = { location_id: place, ingredient_id: item.id };
      const month = await api.listAll('listStockMovements', {
        query: { ...query, start: before(today, 30) },
      });
      const rows =
        month.length >= LAST ? month : await api.listAll('listStockMovements', { query });
      return sortMovements(rows).slice(0, LAST);
    },
    item.id,
    onExpired,
    T.errores.cargar,
  );
  return (
    <section className="inv-section">
      <h3>{T.insumo.movimientos}</h3>
      {data === null && <Loading failed={failed} reload={reload} />}
      {data?.length === 0 && <p className="hint">{T.vacios.movimientos}</p>}
      {data !== null && data.length > 0 && (
        <ul className="inv-moves" aria-label={T.a11y.listaMovimientos}>
          {data.map((m) => {
            const qty = micro(m.qty_delta) ?? 0n;
            const text = qtyText(qty < 0n ? -qty : qty, item.unit);
            return (
              <li key={m.id}>
                <span>{T.insumo.movimiento[KIND[m.kind] ?? 'conteo']}</span>
                <small>{dayText(m.business_date, today)}</small>
                <span className="mono">
                  <span className="sr-only">{(qty > 0n ? T.a11y.entro : T.a11y.salio)(text)}</span>
                  <span aria-hidden="true">
                    {qty > 0n ? '+' : ''}
                    {qtyText(qty, item.unit)}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * An ingredient: what is left, its name, cost and minimum, and its last movements. With no
 * `item` it makes a new one; from a recipe (`start`) it asks only for what the recipe needs.
 */
export function IngredientSheet({
  access,
  place,
  item,
  start,
  all,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  item: Item | null;
  start?: { name: string; unit: BaseUnit };
  /** Every ingredient and preparation: two cannot share a name. */
  all: readonly Ingredient[];
  onSaved: (ingredient: Ingredient) => void;
  onClose: () => void;
}) {
  const { api, onExpired, canWrite, canSeeCosts } = access;
  const was = item?.ingredient ?? null;
  const [first] = useState<Fields>(() => ({
    name: was?.name ?? start?.name ?? '',
    unit: was?.base_unit ?? start?.unit ?? 'g',
    cost: was?.current_cost == null ? '' : shownCost(was.current_cost, was.base_unit),
    min: item?.min == null ? '' : inBig(wire(item.min), item.unit),
    pct: was === null ? '100' : wire(micro(was.yield_pct) ?? 0n),
  }));
  const [form, setForm] = useState(first);
  const [tried, setTried] = useState(false);
  const [key] = useState(newIdempotencyKey);
  const { saving, failure, save } = useSave(onExpired);
  const put = (change: Partial<Fields>) => {
    setForm((f) => ({ ...f, ...change }));
  };
  const changed = (Object.keys(first) as (keyof Fields)[]).filter((k) => form[k] !== first[k]);

  const name = form.name.trim();
  const unit = big(form.unit);
  const twin = all.find((i) => i.id !== was?.id && plain(i.name) === plain(name));
  const pct = micro(form.pct) ?? 0n;
  const bad = {
    name:
      name === ''
        ? T.errores.nombre
        : twin === undefined
          ? undefined
          : T.errores.nombreRepetido(twin.name),
    // One that never had a cost can still change its name or minimum.
    cost:
      (micro(form.cost) ?? 0n) === 0n && (was === null || changed.includes('cost'))
        ? T.errores.costo
        : undefined,
    pct: pct < 1_000_000n || pct > 100_000_000n ? T.errores.aprovecha : undefined,
  };
  const error: Partial<typeof bad> = tried ? bad : {};

  const submit = () => {
    setTried(true);
    if (bad.name !== undefined || bad.cost !== undefined || bad.pct !== undefined) return;
    if (was !== null && changed.length === 0) {
      onClose();
      return;
    }
    const min = wire((micro(form.min) ?? 0n) * per(form.unit));
    const cost = baseCost(form.cost, form.unit);
    const yieldPct = decimal(wire(pct));
    save(async () => {
      let saved: Ingredient;
      if (was === null) {
        saved = await api.call('createIngredient', {
          body: {
            name,
            base_unit: form.unit,
            unit_cost: cost,
            yield_pct: yieldPct,
            ...(form.min === '' ? {} : { levels: withMinimum([], place, min) }),
          },
          idempotencyKey: key,
        });
      } else {
        // Only what changed: an untouched cost keeps its hidden decimals.
        const body: IngredientUpdate = { version: was.version };
        if (changed.includes('name')) body.name = name;
        if (changed.includes('cost')) body.unit_cost = cost;
        if (changed.includes('pct')) body.yield_pct = yieldPct;
        if (changed.includes('min')) body.levels = withMinimum(was.levels ?? [], place, min);
        saved = await api.call('updateIngredient', { path: { id: was.id }, body });
      }
      toast.success(T.avisos.insumoGuardado(saved.name));
      onSaved(saved);
      onClose();
    });
  };

  return (
    <FormSheet
      title={was?.name ?? T.insumo.tituloNuevo}
      {...(canWrite ? { main: T.insumo.guardar } : {})}
      dirty={changed.length > 0}
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
    >
      {item !== null && (
        <div className="inv-now">
          <span>{T.insumo.queda}</span>
          <b className="mono">{qtyText(item.have, item.unit)}</b>
          <Mark item={item} />
        </div>
      )}
      {item !== null && item.have < 0n && (
        <p className="inv-note">
          <b>{T.insumo.negativoTitulo}.</b> {T.insumo.negativoAyuda}
        </p>
      )}
      {canWrite && (
        <>
          <Field label={T.insumo.nombre} error={error.name}>
            <input
              {...(was === null ? { 'data-first': '' } : {})}
              className="inv-text"
              aria-label={T.insumo.nombre}
              aria-invalid={error.name !== undefined}
              placeholder={T.insumo.nombreEjemplo}
              maxLength={120}
              autoComplete="off"
              value={form.name}
              onChange={(e) => {
                put({ name: e.target.value });
              }}
            />
          </Field>
          {was === null && (
            <Field label={T.insumo.unidad}>
              <Pick
                label={T.insumo.unidad}
                options={UNITS}
                value={form.unit}
                onChange={(next) => {
                  put({ unit: next });
                }}
              />
            </Field>
          )}
          <Field label={T.insumo.costo(unit)} error={error.cost}>
            <span className="inv-unit">
              $
              <Num
                label={T.insumo.costo(unit)}
                places={2}
                value={form.cost}
                onValue={(cost) => {
                  put({ cost });
                }}
                invalid={error.cost !== undefined}
              />
            </span>
          </Field>
          {start === undefined && (
            <div className="inv-pair">
              <Field label={T.insumo.minimo}>
                <span className="inv-unit">
                  <Num
                    label={`${T.insumo.minimo} (${unit})`}
                    value={form.min}
                    onValue={(min) => {
                      put({ min });
                    }}
                  />
                  {unit}
                </span>
              </Field>
              <Field label={T.insumo.aprovecha} hint={T.insumo.aprovechaAyuda} error={error.pct}>
                <span className="inv-unit">
                  <Num
                    label={T.insumo.aprovecha}
                    places={2}
                    value={form.pct}
                    onValue={(next) => {
                      put({ pct: next });
                    }}
                    invalid={error.pct !== undefined}
                  />
                  %
                </span>
              </Field>
            </div>
          )}
        </>
      )}
      {item !== null && canSeeCosts && <Movements access={access} place={place} item={item} />}
    </FormSheet>
  );
}
