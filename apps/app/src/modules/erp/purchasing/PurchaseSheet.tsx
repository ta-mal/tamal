import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Purchase, PurchaseLine } from '@tamal/api-client';
import { useServerData } from '../../admin/kit';
import { pesos } from '../costing/costing';
import { useBusinessDate } from '../finance/businessDay';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import {
  dayText,
  dropUndo,
  FormSheet,
  type InventoryAccess,
  Loading,
  useSendOnce,
} from '../inventory/kit';
import { big, bigCost, micro, netCost, qtyText } from '../inventory/rules';
import { nameOf, originOf } from './purchases';
import { PURCHASING_ES as T } from './purchasingStrings';
import { Sums } from './Sums';

const K = T.cancelar;

/** One purchase: what came in, where its money went, and cancelling it. */
export function PurchaseSheet({
  access,
  id,
  name,
  onChanged,
  onClose,
}: {
  access: InventoryAccess;
  id: string;
  name: string;
  /** It was cancelled, or may have been. `was`: what cancelling it would do, read just before. */
  onChanged: (was: Purchase) => void;
  onClose: () => void;
}) {
  const { api, onExpired, canReceive } = access;
  const today = useBusinessDate();
  const [asking, setAsking] = useState(false);
  // Read again when the question opens: what cancelling would do changes with every sale.
  const { data, failed, reload } = useServerData<{ purchase: Purchase; asking: boolean }>(
    async () => ({ purchase: await api.call('getPurchase', { path: { id } }), asking }),
    asking,
    onExpired,
    INVENTORY_ES.errores.cargar,
  );
  // Back from the question, the focus returns to the button that asked it.
  const button = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asking) asked.current = true;
    else if (asked.current) {
      asked.current = false;
      // after the sheet that opens again has taken it
      requestAnimationFrame(() => button.current?.focus());
    }
  }, [asking]);
  const { saving, failure, doubt, send } = useSendOnce(
    onExpired,
    INVENTORY_ES.errores.cancelarSinRespuesta,
  );

  const p = data?.purchase;
  const off = p?.status === 'reversed';
  // shortcut: with some of them gone the contract does not say which; only "none left" is told.
  const gone = p?.cancel?.expenses?.length === 0;
  if (asking && !off) {
    const back = () => {
      setAsking(false);
    };
    const fresh = data?.asking === true ? data.purchase : null;
    return (
      <FormSheet
        key="ask"
        title={K.titulo}
        {...(fresh === null ? {} : { main: K.si })}
        second={
          <button
            type="button"
            className="btn btn-outline"
            disabled={saving || doubt}
            onClick={back}
          >
            {K.no}
          </button>
        }
        saving={saving}
        failure={failure}
        onSubmit={() => {
          if (fresh === null) return;
          send(
            () =>
              api.call('reversePurchase', { path: { id } }).catch((error: unknown) => {
                // it may be cancelled, or already was
                reload();
                onChanged(fresh);
                throw error;
              }),
            () => {
              dropUndo(id); // the Deshacer of saving it would undo it twice
              toast.success(K.hecha);
              onChanged(fresh);
              onClose();
              return undefined;
            },
          );
        }}
        onClose={back}
      >
        {fresh === null ? (
          <Loading failed={failed} reload={reload} />
        ) : (
          <Consequences purchase={fresh} />
        )}
      </FormSheet>
    );
  }
  return (
    <FormSheet
      key="see"
      title={name}
      onClose={onClose}
      {...(canReceive && p?.status === 'confirmed'
        ? {
            second: (
              <button
                ref={button}
                type="button"
                className="btn btn-outline"
                onClick={() => {
                  setAsking(true);
                }}
              >
                {K.boton}
              </button>
            ),
          }
        : {})}
    >
      {p === undefined ? (
        <Loading failed={failed} reload={reload} />
      ) : (
        <>
          <p className="hint">
            {originOf(p)}, {dayText(p.document_date, today).toLowerCase()}
          </p>
          {off && (
            <div className="inv-note buy-note">
              <b>{K.nota}</b>
              <p>{K.notaTexto}</p>
            </div>
          )}
          <ul className="inv-moves buy-lines" aria-label={T.a11y.productos}>
            {p.lines.map((l) => (
              <li key={l.id}>
                <span>
                  {l.ingredient_name ?? l.description}
                  <small>{gone && spentOn(l) !== null ? T.gasto.yaNo : where(l, off)}</small>
                </span>
                <span className="mono">{pesos(l.line_total)}</span>
              </li>
            ))}
          </ul>
          {off ? (
            <dl className="inv-sum buy-sum">
              <div className="is-big">
                <dt>{K.total}</dt>
                <dd className="mono">{pesos(p.total)}</dd>
              </div>
            </dl>
          ) : (
            <Sums
              parts={p.lines.map((l) => ({
                total: l.line_total,
                category: l.ingredient_id != null ? undefined : gone ? null : spentOn(l),
              }))}
              tax={p.tax}
              total={p.total}
            />
          )}
        </>
      )}
    </FormSheet>
  );
}

/** The category of an expense ('' when its name may not be read), or null when it is none. */
const spentOn = (l: PurchaseLine): string | null =>
  l.expense_category_id == null ? null : (l.expense_category_name ?? '');

/** "20 kg, $31.00 por kg", or what became of what is not an ingredient. */
function where(l: PurchaseLine, off: boolean): string {
  if (l.ingredient_id == null) {
    const category = spentOn(l);
    if (category === null) return T.gasto.fuera;
    return (off ? T.gasto.borrado : T.gasto.fue)(category);
  }
  const base = micro(l.qty_base);
  if (l.base_unit == null || base === null || base <= 0n) return T.unidad(l.qty, l.unit);
  const price = netCost(l.line_total, false, base, l.base_unit);
  return `${qtyText(base, l.base_unit)}, ${T.porUnidad(price, big(l.base_unit))}`;
}

/** What will happen, before it does: only what applies to this purchase. */
function Consequences({ purchase: p }: { purchase: Purchase }) {
  const costs = p.cancel?.costs ?? [];
  const below = p.cancel?.below_zero ?? [];
  const stays = p.cancel?.stock_stays ?? [];
  const came = new Set(p.lines.flatMap((l) => l.ingredient_id ?? [])).size;
  // as they are now in Finanzas; not told to who may not see them
  const spent = p.cancel?.expenses ?? null;
  const first = spent?.[0];
  const made = p.lines.some((l) => spentOn(l) !== null && l.line_total > 0);
  return (
    <>
      <p className="hint">
        {nameOf(p)}, {originOf(p)}, {pesos(p.total)}
      </p>
      <ul className="buy-what">
        {came > 0 && (
          <li>
            {stays.length === came
              ? K.inventarioContado
              : [K.inventario, ...(stays.length > 0 ? [K.contado(stays)] : [])].join(' ')}
          </li>
        )}
        {costs.length > 2 ? (
          <li>{K.costos(costs.length)}</li>
        ) : (
          costs.map((c) => (
            <li key={c.ingredient_id}>
              {c.unit_cost == null
                ? K.sinCosto(c.name)
                : K.costo(c.name, bigCost(c.unit_cost, c.base_unit), big(c.base_unit))}
            </li>
          ))
        )}
        {spent === null && made && <li>{K.susGastos}</li>}
        {spent !== null && spent.length > 1 ? (
          <li>{K.gastos(spent.length)}</li>
        ) : (
          first !== undefined && <li>{K.gasto(first.category_name, pesos(first.amount))}</li>
        )}
        <li>
          {K.queda}
          {p.capture === 'cfdi' && ` ${K.otraVez}`}
        </li>
      </ul>
      {below.length > 0 && <p className="inv-note">{K.negativo(below)}</p>}
    </>
  );
}
