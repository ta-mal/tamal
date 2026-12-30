import { type ReactNode, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  decimal,
  type Ingredient,
  isApiError,
  newIdempotencyKey,
  type StorageArea,
  type Supplier,
} from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { SlidePanel } from '../../../ui/SlidePanel';
import { useServerData } from '../../admin/kit';
import { badYield, sameName } from './IngredientSheet';
import { INVENTORY_ES as T } from './inventoryStrings';
import { Field, type InventoryAccess, Loading, noAnswer, Num, said, useSave } from './kit';
import {
  amountOf,
  big,
  costPer,
  isPack,
  MEASURES,
  micro,
  named,
  type NewUnit,
  newUnit,
  ONE,
  PACKS,
  per,
  wire,
  wireUnit,
  worthFits,
} from './rules';

/** The option of a list that writes a new one. */
const NEW = '+';

/** As typed. `unit` is what the amount, the minimum and the maximum are in. */
interface Fields {
  name: string;
  unit: NewUnit;
  qty: string;
  /** What each pack brings: "12 lata", and then each can "355 ml". */
  holds: string;
  holdsUnit: NewUnit;
  inner: string;
  innerUnit: NewUnit;
  cost: string;
  min: string;
  max: string;
  pct: string;
  /** An id, '' for none, or `NEW` with its name. */
  area: string;
  areaName: string;
  supplier: string;
  supplierName: string;
}
const EMPTY: Fields = {
  name: '',
  unit: 'kg',
  qty: '',
  holds: '',
  holdsUnit: 'pza',
  inner: '',
  innerUnit: 'ml',
  cost: '',
  min: '',
  max: '',
  pct: '100',
  area: '',
  areaName: '',
  supplier: '',
  supplierName: '',
};

/** The API itself answered, not a proxy in front of it while it is away. */
const answered = (error: unknown, ...statuses: number[]) =>
  isApiError(error) && error.code !== 'bad_response' && statuses.includes(error.status);
/** The server read this very request and refused it: an earlier try of it was not stored, or its
 * key would have answered. */
const refused = (error: unknown) => answered(error, 404, 409, 422);

function UnitSelect({
  label,
  packs,
  value,
  onChange,
}: {
  label: string;
  packs: readonly NewUnit[];
  value: NewUnit;
  onChange: (unit: NewUnit) => void;
}) {
  const options = (units: readonly NewUnit[]) => units.map((u) => <option key={u}>{u}</option>);
  return (
    <select
      className="inv-text"
      aria-label={label}
      value={value}
      onChange={(e) => {
        onChange(e.target.value as NewUnit);
      }}
    >
      {packs.length === 0 ? (
        options(MEASURES)
      ) : (
        <>
          <optgroup label={T.insumo.medidas}>{options(MEASURES)}</optgroup>
          <optgroup label={T.insumo.presentaciones}>{options(packs)}</optgroup>
        </>
      )}
    </select>
  );
}

/** One of a list, none, or a new one written here. One that is already there is offered. */
function PickOrNew({
  words,
  all,
  value,
  name,
  canCreate,
  error,
  onChange,
}: {
  words: { nombre: string; ninguno: string; nuevo: string };
  all: readonly { id: string; name: string }[];
  value: string;
  name: string;
  canCreate: boolean;
  error: string | undefined;
  onChange: (value: string, name: string) => void;
}) {
  /** Back in the list: the field that had the focus is gone. */
  const back = useRef(false);
  if (value !== NEW) {
    return (
      <Field label={words.nombre}>
        <select
          className="inv-text"
          autoFocus={back.current}
          aria-label={words.nombre}
          value={value}
          onChange={(e) => {
            onChange(e.target.value, '');
          }}
        >
          <option value="">{words.ninguno}</option>
          {all.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
          {canCreate && <option value={NEW}>+ {words.nuevo}</option>}
        </select>
      </Field>
    );
  }
  const twin = named(all, name);
  const choose = (id: string) => {
    back.current = true;
    onChange(id, '');
  };
  return (
    <Field label={words.nuevo} error={error}>
      <span className="inv-unit">
        <input
          className="inv-text"
          autoFocus
          aria-label={words.nuevo}
          aria-invalid={error !== undefined}
          maxLength={120}
          autoComplete="off"
          value={name}
          onChange={(e) => {
            onChange(NEW, e.target.value);
          }}
        />
        <button
          type="button"
          className="inv-x"
          aria-label={T.insumo.elegir(words.nombre)}
          onClick={() => {
            choose('');
          }}
        >
          <Icon name="close" />
        </button>
      </span>
      {twin !== undefined && (
        <button
          type="button"
          className="btn btn-outline inv-use"
          onClick={() => {
            choose(twin.id);
          }}
        >
          {T.insumo.usar(twin.name)}
        </button>
      )}
    </Field>
  );
}

/**
 * A new ingredient over the page, with the pack it is bought in, and a supplier or a storage area
 * made on the way. One Guardar is up to four requests (supplier, area, ingredient, first amount),
 * each with a key of its own. While one has no answer nothing can be changed: Guardar sends that
 * same request again, which the server stores once.
 */
export function NewIngredientPanel({
  access,
  place,
  all,
  start,
  onMade,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  /** What was already written where this was opened from. */
  start?: { name: string; unit: NewUnit };
  /** It is stored, and this closes. */
  onMade?: (ingredient: Ingredient) => void;
  /** Every ingredient and preparation: two cannot share a name. */
  all: readonly Ingredient[];
  /** Something was saved, or may have been: read the list again. */
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired, locations, canReceive, canOrder } = access;
  const form = useRef<HTMLFormElement>(null);
  const formId = useId();
  const [first] = useState<Fields>(() => ({ ...EMPTY, ...start }));
  const [typed, setTyped] = useState(first);
  const [tried, setTried] = useState(false);
  /** The list read just before creating, when it already had this name. */
  const [fresh, setFresh] = useState<readonly Ingredient[] | null>(null);
  const [keys] = useState(() => ({
    supplier: newIdempotencyKey(),
    area: newIdempotencyKey(),
    ingredient: newIdempotencyKey(),
    opening: newIdempotencyKey(),
  }));
  /** The last request had no answer: it may be stored. */
  const [doubt, setDoubt] = useState(false);
  /** The ingredient was sent and nobody knows if it is stored: its name is not somebody else's. */
  const asked = useRef(false);
  /** It is stored: only its first amount is left. */
  const [made, setMade] = useState<Ingredient | null>(null);
  const { saving, failure, save } = useSave(onExpired);
  const read = async (): Promise<{
    areas: StorageArea[];
    /** Null: this account, or this server, has no list of them. */
    suppliers: Supplier[] | null;
  }> => {
    const [areas, suppliers] = await Promise.all([
      api.listAll('listStorageAreas'),
      canOrder
        ? api.listAll('listSuppliers').catch((error: unknown) => {
            if (answered(error, 404)) return null;
            throw error;
          })
        : null,
    ]);
    return { areas: areas.filter((a) => a.location_id === place), suppliers };
  };
  const { data, failed, reload, change } = useServerData(read, place, onExpired, T.errores.cargar);
  const put = (next: Partial<Fields>) => {
    setTyped((f) => ({ ...f, ...next }));
  };
  const dirty = (Object.keys(EMPTY) as (keyof Fields)[]).some((k) => typed[k] !== first[k]);

  const name = typed.name.trim();
  const nested = isPack(typed.unit) && isPack(typed.holdsUnit);
  const unit = newUnit(typed.unit, [
    { qty: typed.holds, unit: typed.holdsUnit },
    { qty: typed.inner, unit: typed.innerUnit },
  ]);
  const size = 'bad' in unit ? null : unit.size;
  /** What one costs is said by the pack, or by the kg, L or piece. */
  const byPack = 'bad' in unit || isPack(typed.unit);
  const costUnit = byPack ? typed.unit : big(unit.base);
  const cost =
    'bad' in unit ? null : costPer(typed.cost, byPack ? unit.size : per(unit.base) * ONE);
  const qty = size === null ? 0n : amountOf(typed.qty, size);
  const min = size === null ? 0n : amountOf(typed.min, size);
  const max = size === null ? 0n : amountOf(typed.max, size);
  const twin = sameName(all, name) ?? sameName(fresh ?? [], name);
  const amount = (text: string, base: bigint | null) =>
    text !== '' && micro(text) === null
      ? T.errores.contado
      : base === null
        ? T.errores.noCabe
        : undefined;
  const pack = (index: number, text: string, of: NewUnit) =>
    !('bad' in unit) || unit.bad !== index
      ? undefined
      : (micro(text) ?? 0n) === 0n
        ? T.errores.trae(of)
        : T.errores.noCabe;
  const newOne = (value: string, text: string, rows: readonly { name: string }[] | null) => {
    if (value !== NEW) return undefined;
    if (text.trim() === '') return T.errores.nombre;
    const same = named(rows ?? [], text);
    return same === undefined ? undefined : T.errores.yaExiste(same.name);
  };
  const bad = {
    name:
      name === ''
        ? T.errores.nombre
        : twin === undefined
          ? undefined
          : T.errores.nombreRepetido(twin.name),
    holds: pack(0, typed.holds, typed.unit),
    inner: pack(1, typed.inner, typed.holdsUnit),
    qty:
      amount(typed.qty, qty) ??
      (qty !== null && cost !== null && !worthFits(qty, cost) ? T.errores.noCabe : undefined),
    cost: (micro(typed.cost) ?? 0n) === 0n || cost === 0n ? T.errores.costo : undefined,
    min:
      amount(typed.min, min) ??
      (typed.min !== '' && typed.max !== '' && min !== null && max !== null && min > max
        ? T.errores.minimo
        : undefined),
    max: amount(typed.max, max),
    pct: badYield(micro(typed.pct) ?? 0n) ? T.errores.aprovecha : undefined,
    area: newOne(typed.area, typed.areaName, data?.areas ?? null),
    supplier: newOne(typed.supplier, typed.supplierName, data?.suppliers ?? null),
  };
  const locked = doubt || made !== null;
  // what may be stored is in the lists by now: it is not somebody else's name
  const error: Partial<typeof bad> = tried && !locked ? bad : {};
  /** One that is there already is said while it is written. */
  const seen = (key: 'area' | 'supplier') =>
    typed[`${key}Name`].trim() === '' ? error[key] : bad[key];

  const submit = () => {
    setTried(true);
    if (!locked && Object.values(bad).some((each) => each !== undefined)) {
      requestAnimationFrame(() => {
        form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
      });
      return;
    }
    if ('bad' in unit || cost === null) return;
    save(async () => {
      let unsure = doubt;
      let row = made;
      /** Each request on its own: once it answers, a failure of the next one is not about it. */
      const send = async <R,>(run: () => Promise<R>): Promise<R> => {
        try {
          const answer = await run();
          unsure = false;
          return answer;
        } catch (error) {
          if (noAnswer(error)) unsure = true;
          else if (refused(error)) unsure = false;
          throw error;
        }
      };
      try {
        if (row === null) {
          let { supplier, area } = typed;
          if (!doubt && (supplier === NEW || area === NEW)) {
            // another tablet may have made it since this opened
            const now = await read();
            change(() => now);
            if (
              newOne(supplier, typed.supplierName, now.suppliers) !== undefined ||
              newOne(area, typed.areaName, now.areas) !== undefined
            )
              return 'stay';
          }
          if (supplier === NEW) {
            const body = { name: typed.supplierName.trim() };
            const one = await send(() =>
              api.call('createSupplier', { body, idempotencyKey: keys.supplier }),
            );
            keys.supplier = newIdempotencyKey();
            supplier = one.id;
            // chosen from now on: whatever fails after this does not create it again
            change((d) => ({ ...d, suppliers: [...(d.suppliers ?? []), one] }));
            put({ supplier, supplierName: '' });
          }
          if (area === NEW) {
            const body = { location_id: place, name: typed.areaName.trim() };
            const one = await send(() =>
              api.call('createStorageArea', { body, idempotencyKey: keys.area }),
            );
            keys.area = newIdempotencyKey();
            area = one.id;
            change((d) => ({ ...d, areas: [...d.areas, one] }));
            put({ area, areaName: '' });
          }
          if (!asked.current) {
            // the list behind can be old: after a save with no answer, or by another tablet
            const now = await api.listAll('listIngredients');
            if (sameName(now, name) !== undefined) {
              setFresh(now);
              setDoubt(false);
              onSaved();
              return 'stay';
            }
          }
          const level = {
            ...(area !== '' && { storage_area_id: area }),
            ...(typed.min !== '' && min !== null && { min_qty: wire(min) }),
            ...(typed.max !== '' && max !== null && { max_qty: wire(max) }),
          };
          asked.current = true;
          row = await send(() =>
            api.call('createIngredient', {
              body: {
                name,
                base_unit: unit.base,
                purchase_units: unit.packs.map((p, n) => ({
                  name: p.name,
                  qty_base: wire(p.size),
                  is_default: n === 0,
                })),
                unit_cost: wire(cost),
                yield_pct: decimal(wire(micro(typed.pct) ?? 0n)),
                ...(supplier !== '' && { default_supplier_id: supplier }),
                ...(Object.keys(level).length > 0 && {
                  levels: [{ location_id: place, ...level }],
                }),
              },
              idempotencyKey: keys.ingredient,
            }),
          );
          setMade(row);
        }
        if (qty !== null && qty > 0n) {
          const line = {
            ingredient_id: row.id,
            qty: wire(micro(typed.qty) ?? 0n),
            unit: wireUnit(typed.unit),
          };
          const body = {
            location_id: place,
            kind: 'opening_balance' as const, // a count would report it as goods that turned up
            lines: [line],
          };
          await send(() =>
            api.call('createStockAdjustment', { body, idempotencyKey: keys.opening }),
          );
        }
        toast.success(T.avisos.insumoGuardado(row.name));
      } catch (error) {
        if (row === null && !unsure) asked.current = false;
        if (row === null && refused(error)) reload(); // a name taken meanwhile is offered
        if (row === null || !refused(error)) {
          setDoubt(unsure);
          throw error;
        }
        // sent again it would be refused again: the ingredient is in the list, with nothing yet
        toast.error(T.errores.sinCantidad(row.name, said(error)));
      } finally {
        if (asked.current) onSaved();
      }
      onMade?.(row);
      onClose();
      return undefined;
    });
  };

  const number = (
    field: 'qty' | 'holds' | 'inner' | 'min' | 'max',
    label: string,
    suffix: string | null = null,
  ) => (
    <Field label={label} error={error[field]}>
      <span className="inv-unit">
        <Num
          label={suffix === null ? label : `${label} (${suffix})`}
          value={typed[field]}
          onValue={(value) => {
            put({ [field]: value });
          }}
          invalid={error[field] !== undefined}
        />
        {suffix}
      </span>
    </Field>
  );
  const measure = (
    field: 'holdsUnit' | 'innerUnit',
    of: NewUnit,
    packs: readonly NewUnit[],
  ): ReactNode => (
    <Field label={T.insumo.medidas}>
      <UnitSelect
        label={T.insumo.traeUnidad(of)}
        packs={packs}
        value={typed[field]}
        onChange={(next) => {
          put({ [field]: next });
        }}
      />
    </Field>
  );
  const message =
    failure === null
      ? null
      : made === null
        ? doubt
          ? T.errores.sinRespuesta
          : failure
        : doubt
          ? T.errores.cantidadSinRespuesta
          : T.errores.sinCantidad(made.name, failure);
  return (
    <SlidePanel
      title={T.insumo.tituloNuevo}
      dirty={dirty}
      busy={saving}
      onClose={() => {
        if (asked.current) onSaved();
        onClose();
      }}
      footer={
        <>
          {message !== null && (
            <p className="field-error" role="alert">
              {message}
            </p>
          )}
          <button type="submit" form={formId} className="btn btn-primary" disabled={saving}>
            {saving && <Spinner />}
            {saving ? T.shell.guardando : T.insumo.guardarPanel}
          </button>
        </>
      }
    >
      {/* `inventory` again: the picture that slides out is outside the page */}
      <form
        id={formId}
        ref={form}
        className="inventory"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <fieldset className="inv-panel" disabled={saving || locked}>
          <Field label={T.insumo.nombre} error={error.name}>
            <input
              className="inv-text"
              aria-label={T.insumo.nombre}
              aria-invalid={error.name !== undefined}
              maxLength={120}
              autoComplete="off"
              value={typed.name}
              onChange={(e) => {
                put({ name: e.target.value });
              }}
            />
          </Field>
          {locations.length > 1 && (
            <dl className="inv-facts">
              <div>
                <dt>{T.insumo.sucursal}</dt>
                <dd>{locations.find((l) => l.id === place)?.name}</dd>
              </div>
            </dl>
          )}
          <div className="inv-pair">
            <Field label={T.insumo.presentacion}>
              <UnitSelect
                label={T.insumo.presentacion}
                packs={PACKS}
                value={typed.unit}
                onChange={(next) => {
                  // a box of boxes is not one
                  put({ unit: next, ...(typed.holdsUnit === next && { holdsUnit: 'pza' }) });
                }}
              />
            </Field>
            {number('qty', T.insumo.cantidad)}
          </div>
          {isPack(typed.unit) && (
            <div className="inv-pair">
              {number('holds', T.insumo.trae(typed.unit))}
              {measure(
                'holdsUnit',
                typed.unit,
                PACKS.filter((p) => p !== typed.unit),
              )}
            </div>
          )}
          {nested && (
            <div className="inv-pair">
              {number('inner', T.insumo.trae(typed.holdsUnit))}
              {measure('innerUnit', typed.holdsUnit, [])}
            </div>
          )}
          <Field label={T.insumo.costo(costUnit)} error={error.cost}>
            <span className="inv-unit">
              $
              <Num
                label={T.insumo.costo(costUnit)}
                places={2}
                value={typed.cost}
                onValue={(next) => {
                  put({ cost: next });
                }}
                invalid={error.cost !== undefined}
              />
            </span>
          </Field>
          <div className="inv-pair">
            {number('min', T.insumos.colMinimo, typed.unit)}
            {number('max', T.insumos.colMaximo, typed.unit)}
          </div>
          {data === null ? (
            <Loading failed={failed} reload={reload} />
          ) : (
            <>
              <PickOrNew
                words={T.insumo.almacen}
                all={data.areas}
                value={typed.area}
                name={typed.areaName}
                canCreate
                error={seen('area')}
                onChange={(area, areaName) => {
                  put({ area, areaName });
                }}
              />
              {data.suppliers !== null && (
                <PickOrNew
                  words={T.insumo.proveedor}
                  all={data.suppliers}
                  value={typed.supplier}
                  name={typed.supplierName}
                  canCreate={canReceive}
                  error={seen('supplier')}
                  onChange={(supplier, supplierName) => {
                    put({ supplier, supplierName });
                  }}
                />
              )}
            </>
          )}
          <Field label={T.insumo.aprovecha} hint={T.insumo.aprovechaAyuda} error={error.pct}>
            <span className="inv-unit">
              <Num
                label={T.insumo.aprovecha}
                places={2}
                value={typed.pct}
                onValue={(next) => {
                  put({ pct: next });
                }}
                invalid={error.pct !== undefined}
              />
              %
            </span>
          </Field>
        </fieldset>
      </form>
    </SlidePanel>
  );
}
