import { useState } from 'react';
import { toast } from 'sonner';
import { type BaseUnit, decimal, type Ingredient, newIdempotencyKey } from '@tamal/api-client';
import { INVENTORY_ES as T } from './inventoryStrings';
import { Field, FormSheet, type InventoryAccess, Num, Pick, useSave } from './kit';
import { baseCost, big, micro, per, plain, wire } from './rules';

const UNITS = Object.entries(T.insumo.unidades) as [BaseUnit, string][];

/** As typed: costs and minimums in kg, L or pieces. */
interface Fields {
  name: string;
  unit: BaseUnit;
  cost: string;
  min: string;
  pct: string;
}

/** Another ingredient or preparation already has this name. */
export const sameName = (all: readonly Ingredient[], name: string, id?: string) =>
  all.find((i) => i.id !== id && i.is_active !== false && plain(i.name) === plain(name));

/** What is left once clean, in millionths, is from 1 to 100 %. */
export const badYield = (pct: bigint): boolean => pct < 1_000_000n || pct > 100_000_000n;

/** A new ingredient; from a recipe (`start`) it asks only for what the recipe needs. */
export function IngredientSheet({
  access,
  place,
  start,
  all,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  start?: { name: string; unit: BaseUnit };
  /** Every ingredient and preparation: two cannot share a name. */
  all: readonly Ingredient[];
  onSaved: (ingredient: Ingredient) => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const [first] = useState<Fields>(() => ({
    name: start?.name ?? '',
    unit: start?.unit ?? 'g',
    cost: '',
    min: '',
    pct: '100',
  }));
  const [form, setForm] = useState(first);
  const [tried, setTried] = useState(false);
  const [key] = useState(newIdempotencyKey);
  const { saving, failure, save } = useSave(onExpired);
  const put = (change: Partial<Fields>) => {
    setForm((f) => ({ ...f, ...change }));
  };
  const dirty = (Object.keys(first) as (keyof Fields)[]).some((k) => form[k] !== first[k]);

  const name = form.name.trim();
  const unit = big(form.unit);
  const twin = sameName(all, name);
  const pct = micro(form.pct) ?? 0n;
  const bad = {
    name:
      name === ''
        ? T.errores.nombre
        : twin === undefined
          ? undefined
          : T.errores.nombreRepetido(twin.name),
    cost: (micro(form.cost) ?? 0n) === 0n ? T.errores.costo : undefined,
    pct: badYield(pct) ? T.errores.aprovecha : undefined,
  };
  const error: Partial<typeof bad> = tried ? bad : {};

  const submit = () => {
    setTried(true);
    if (bad.name !== undefined || bad.cost !== undefined || bad.pct !== undefined) return;
    const min = wire((micro(form.min) ?? 0n) * per(form.unit));
    save(async () => {
      const saved = await api.call('createIngredient', {
        body: {
          name,
          base_unit: form.unit,
          unit_cost: baseCost(form.cost, form.unit),
          yield_pct: decimal(wire(pct)),
          ...(form.min === '' ? {} : { levels: [{ location_id: place, min_qty: min }] }),
        },
        idempotencyKey: key,
      });
      toast.success(T.avisos.insumoGuardado(saved.name));
      onSaved(saved);
      onClose();
    });
  };

  return (
    <FormSheet
      title={T.insumo.tituloNuevo}
      main={T.insumo.guardar}
      dirty={dirty}
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field label={T.insumo.nombre} error={error.name}>
        <input
          data-first=""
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
    </FormSheet>
  );
}
