import { type ReactNode, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  decimal,
  type Ingredient,
  type IngredientPricePoint,
  type IngredientUpdate,
  newIdempotencyKey,
  type StockMovement,
} from '@tamal/api-client';
import { S } from '../../../strings';
import { Spinner } from '../../../ui/Shell';
import { SlidePanel } from '../../../ui/SlidePanel';
import { useServerData } from '../../admin/kit';
import { useBusinessDate } from '../finance/businessDay';
import { badYield, sameName } from './IngredientSheet';
import { INVENTORY_ES as T } from './inventoryStrings';
import {
  costText,
  dateText,
  dayText,
  Field,
  type InventoryAccess,
  Loading,
  Mark,
  noAnswer,
  Num,
  Qty,
  sayWithUndo,
  useSave,
} from './kit';
import {
  baseCost,
  big,
  bigCost,
  inBig,
  type Item,
  micro,
  per,
  qtyText,
  shownCost,
  wire,
  wireUnit,
  withLevels,
} from './rules';

const KIND: Partial<Record<StockMovement['kind'], keyof typeof T.insumo.movimiento>> = {
  purchase: 'llego',
  purchase_reversal: 'llego',
  sale: 'venta',
  sale_return: 'venta',
  waste: 'merma',
  opening_balance: 'inicial',
}; // the rest are adjustments, as after a count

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
      const query = { location_id: place, ingredient_id: item.id, newest_first: true, limit: LAST };
      return (await api.call('listStockMovements', { query })).items;
    },
    `${item.id} ${String(item.have)}`, // a count just saved is here too
    onExpired,
    T.errores.cargar,
  );
  return (
    <section className="inv-section">
      <h3>{T.insumo.movimientos}</h3>
      {(data === null || failed !== null) && <Loading failed={failed} reload={reload} />}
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

/** What was paid for it, the last one first. */
function Prices({ access, item }: { access: InventoryAccess; item: Item }) {
  const { api, onExpired } = access;
  const { data, failed, reload } = useServerData<IngredientPricePoint[]>(
    () => api.listAll('getIngredientPriceHistory', { path: { id: item.id } }),
    item.id,
    onExpired,
    T.errores.cargar,
  );
  if (data === null) return <Loading failed={failed} reload={reload} />;
  if (data.length === 0) return <p className="hint">{T.vacios.precios}</p>;
  return (
    <ul className="inv-moves" aria-label={T.insumo.precios}>
      {[...data].reverse().map((p, n) => (
        <li key={data.length - n}>
          <span>{p.supplier_name ?? S.dishCosts.sources[p.source]}</span>
          <small>{dateText(p.effective_from)}</small>
          <span className="mono">
            {T.insumos.costoPor(bigCost(p.unit_price, item.unit), big(item.unit))}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Closed until asked for; what is inside is read only then. */
function More({
  title,
  force = false,
  children,
}: {
  title: string;
  /** There is something to correct in it. */
  force?: boolean;
  children: ReactNode;
}) {
  const [asked, setAsked] = useState(false);
  const open = asked || force;
  return (
    <details
      className="inv-more"
      open={open}
      onToggle={(e) => {
        setAsked(e.currentTarget.open);
      }}
    >
      <summary>{title}</summary>
      {open && <div className="inv-more-body">{children}</div>}
    </details>
  );
}

/** As typed, in kg, L or pieces. */
interface Fields {
  count: string;
  min: string;
  max: string;
  name: string;
  cost: string;
  pct: string;
}

/** An ingredient over the page: count it and say its minimum and maximum; under that, its name and
 * cost, what was paid for it and its last movements. Without `canWrite` it only shows. */
export function IngredientPanel({
  access,
  place,
  item,
  all,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  item: Item;
  /** Every ingredient and preparation: two cannot share a name. */
  all: readonly Ingredient[];
  /** Something was saved, or may have been: read the list again. */
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired, canWrite, canSeeCosts } = access;
  const was = item.ingredient;
  const unit = big(item.unit);
  const form = useRef<HTMLFormElement>(null);
  const formId = useId();
  const now: Fields = {
    count: '',
    min: item.min === null ? '' : inBig(wire(item.min), item.unit),
    max: item.max === null ? '' : inBig(wire(item.max), item.unit),
    name: was.name,
    cost: was.current_cost == null ? '' : shownCost(was.current_cost, item.unit),
    pct: wire(micro(was.yield_pct) ?? 0n),
  };
  // Only what was typed: the rest follows the server, also when it is read again with this open.
  const [mine, setMine] = useState<Partial<Fields>>({});
  const typed: Fields = { ...now, ...mine };
  const [tried, setTried] = useState(false);
  /** The count that was sent and its key: the same one again is a retry, never a second count. */
  const sent = useRef<{ qty: string; key: string } | null>(null);
  /** What was sent with no answer, and the list of then: it may be stored until another is read. */
  const [doubt, setDoubt] = useState<{ fields: (keyof Fields)[]; list: typeof all } | null>(null);
  const [warned, setWarned] = useState(false);
  const unread = doubt !== null && doubt.list === all;
  /** The list of now, also inside a save that began with another. */
  const shown = useRef(all);
  shown.current = all;
  const { saving, failure, save } = useSave(onExpired);
  const put = (change: Partial<Fields>) => {
    setMine((f) => ({ ...f, ...change }));
  };
  const changed = (Object.keys(now) as (keyof Fields)[]).filter((k) => typed[k] !== now[k]);

  const name = typed.name.trim();
  const twin = sameName(all, name, was.id);
  const counted = micro(typed.count);
  const base = (text: string) => {
    const value = micro(text);
    return value === null ? null : value * per(item.unit);
  };
  const min = base(typed.min);
  const max = base(typed.max);
  const pct = micro(typed.pct) ?? 0n;
  const noNumber = (text: string) =>
    text !== '' && micro(text) === null ? T.errores.contado : undefined;
  // What was not touched stops nothing: an old name twice does not keep anyone from counting.
  const bad = {
    count: noNumber(typed.count),
    min:
      noNumber(typed.min) ??
      (min !== null && max !== null && min > max ? T.errores.minimo : undefined),
    max: noNumber(typed.max),
    name:
      !changed.includes('name') || (name !== '' && twin === undefined)
        ? undefined
        : twin === undefined
          ? T.errores.nombre
          : T.errores.nombreRepetido(twin.name),
    // One that never had a cost can still change the rest.
    cost:
      changed.includes('cost') && (micro(typed.cost) ?? 0n) === 0n ? T.errores.costo : undefined,
    pct: changed.includes('pct') && badYield(pct) ? T.errores.aprovecha : undefined,
  };
  const error: Partial<typeof bad> = tried ? bad : {};

  const saveCount = async (qty: bigint) => {
    const text = wire(qty);
    if (sent.current?.qty !== text) sent.current = { qty: text, key: newIdempotencyKey() };
    const made = await api.call('createQuickCount', {
      body: {
        location_id: place,
        lines: [{ ingredient_id: item.id, entries: [{ qty: text, unit: wireUnit(unit) }] }],
      },
      idempotencyKey: sent.current.key,
    });
    sent.current = null;
    put({ count: '' }); // if what follows fails, it is not counted again
    sayWithUndo(
      T.avisos.conteoDeUno(qtyText(qty * per(item.unit), item.unit), was.name),
      T.avisos.conteoDeshecho,
      () => api.call('undoCount', { path: { id: made.id } }),
      onSaved,
      `count-${item.id}`, // a correction takes the place of what it corrects
    );
  };
  const saveRest = async () => {
    // Only what changed: an untouched cost keeps its hidden decimals.
    const body: IngredientUpdate = { version: was.version };
    if (changed.includes('name')) body.name = name;
    if (changed.includes('cost')) body.unit_cost = baseCost(typed.cost, item.unit);
    if (changed.includes('pct')) body.yield_pct = decimal(wire(pct));
    if (changed.includes('min') || changed.includes('max')) {
      body.levels = withLevels(was.levels ?? [], place, {
        ...(changed.includes('min') && { min_qty: min === null ? null : wire(min) }),
        ...(changed.includes('max') && { max_qty: max === null ? null : wire(max) }),
      });
    }
    const saved = await api.call('updateIngredient', { path: { id: was.id }, body });
    toast.success(T.avisos.insumoGuardado(saved.name));
  };
  const submit = () => {
    setTried(true);
    if (Object.values(bad).some((each) => each !== undefined)) {
      requestAnimationFrame(() => {
        form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
      });
      return;
    }
    // Put back after a save with no answer: `now` may not be what the server has.
    if (unread && doubt.fields.some((k) => !changed.includes(k))) {
      setWarned(true);
      onSaved();
      return;
    }
    setWarned(false);
    if (changed.length === 0) {
      onClose();
      return;
    }
    save(async () => {
      const rest = changed.filter((k) => k !== 'count');
      let sending: (keyof Fields)[] = ['count'];
      try {
        if (counted !== null) await saveCount(counted);
        sending = rest;
        if (rest.length > 0) await saveRest();
      } catch (error) {
        if (noAnswer(error)) {
          setDoubt({ fields: [...(unread ? doubt.fields : []), ...sending], list: shown.current });
        }
        throw error;
      } finally {
        // also after a failure: it may have been saved, and a retry needs the version of now
        onSaved();
      }
      onClose();
    });
  };

  const quantity = (field: 'count' | 'min' | 'max', label: string, wrong?: string) => (
    <Field label={label} error={wrong}>
      <span className="inv-unit">
        <Num
          label={`${label} (${unit})`}
          value={typed[field]}
          onValue={(value) => {
            put({ [field]: value });
          }}
          invalid={wrong !== undefined}
        />
        {unit}
      </span>
    </Field>
  );
  return (
    <SlidePanel
      title={was.name}
      dirty={changed.length > 0}
      busy={saving}
      onClose={() => {
        if (unread) onSaved();
        onClose();
      }}
      {...(canWrite && {
        footer: (
          <>
            {(failure !== null || (warned && unread)) && (
              <p className="field-error" role="alert">
                {warned && unread ? T.errores.sinRespuesta : failure}
              </p>
            )}
            <button type="submit" form={formId} className="btn btn-primary" disabled={saving}>
              {saving && <Spinner />}
              {saving ? T.shell.guardando : T.insumo.guardarPanel}
            </button>
          </>
        ),
      })}
    >
      {/* `inventory` again: the picture that slides out is outside the page */}
      <form
        id={formId}
        ref={form}
        className="inventory inv-panel"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (canWrite) submit();
        }}
      >
        <dl className="inv-facts">
          <div>
            <dt>{T.insumos.colExistencia}</dt>
            <dd>
              <Qty main value={item.have} unit={item.unit} />
              <Mark item={item} />
            </dd>
          </div>
          {!canWrite && (
            <>
              <div>
                <dt>{T.insumos.colMinimo}</dt>
                <dd>
                  <Qty value={item.min} unit={item.unit} />
                </dd>
              </div>
              <div>
                <dt>{T.insumos.colMaximo}</dt>
                <dd>
                  <Qty value={item.max} unit={item.unit} />
                </dd>
              </div>
            </>
          )}
          {canSeeCosts && (
            <div>
              <dt>{T.insumo.costoSinIva}</dt>
              <dd>{costText(was)}</dd>
            </div>
          )}
        </dl>
        {canWrite && (
          <>
            {quantity('count', T.insumo.contado, error.count)}
            <div className="inv-pair">
              {quantity('min', T.insumos.colMinimo, error.min)}
              {quantity('max', T.insumos.colMaximo, error.max)}
            </div>
            <More
              title={T.insumo.datos}
              force={
                error.name !== undefined || error.cost !== undefined || error.pct !== undefined
              }
            >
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
              <div className="inv-pair">
                <Field label={T.insumo.costo(unit)} error={error.cost}>
                  <span className="inv-unit">
                    $
                    <Num
                      label={T.insumo.costo(unit)}
                      places={2}
                      value={typed.cost}
                      onValue={(cost) => {
                        put({ cost });
                      }}
                      invalid={error.cost !== undefined}
                    />
                  </span>
                </Field>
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
              </div>
            </More>
          </>
        )}
        {canSeeCosts && (
          <>
            <More title={T.insumo.precios}>
              <Prices access={access} item={item} />
            </More>
            <Movements access={access} place={place} item={item} />
          </>
        )}
      </form>
    </SlidePanel>
  );
}
