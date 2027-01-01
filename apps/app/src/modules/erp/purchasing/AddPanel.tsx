import { useEffect, useId, useRef, useState } from 'react';
import {
  type BaseUnit,
  centavos,
  type Ingredient,
  isApiError,
  type Purchase,
  type PurchaseOrder,
  type PurchaseSummary,
} from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { SlidePanel } from '../../../ui/SlidePanel';
import { SlideTabs } from '../../../ui/SlideTabs';
import { useServerData } from '../../admin/kit';
import { pesos } from '../costing/costing';
import { businessDay, useBusinessDate } from '../finance/businessDay';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import {
  before,
  Changed,
  dayText,
  FormSheet,
  type InventoryAccess,
  Loading,
  refused,
  sayWithUndo,
  useSendOnce,
} from '../inventory/kit';
import { type Item, micro, qtyText, toBase, typedCents, wire, wireUnit } from '../inventory/rules';
import { Arrivals, arrivals, type Changes } from './Arrivals';
import { Bought, ChooseXml, savedOn } from './Bought';
import { Loose, type LooseGoods, looseSays, NO_GOODS } from './Loose';
import { cameMeanwhile, orderList } from './orders';
import { NEAR_DAYS, nameOf, orderCategories, withInvoice } from './purchases';
import { PurchaseSheet } from './PurchaseSheet';
import { PURCHASING_ES as P } from './purchasingStrings';
import type { Draft } from './Review';
import { Told } from './Told';
import './purchasing.css';

const T = P.agregar;
const O = P.pedidos;

/** An invoice with a few hundred lines takes its time to go up and be read. */
const SLOW_MS = 60_000;

const TABS = [
  { value: 'orders', label: O.titulo },
  { value: 'loose', label: T.sinPedido },
  { value: 'bought', label: P.titulo },
] as const;
type Tab = (typeof TABS)[number]['value'];

/** What is typed and not saved. */
export interface Typing {
  /** By order: going back to the list, or to another tab, loses nothing. */
  orders: Readonly<Record<string, Changes>>;
  loose: LooseGoods;
}
export const wasTyped = ({ orders, loose }: Typing): boolean =>
  loose.qty !== '' ||
  loose.paid !== '' ||
  Object.values(orders).some((lines) => Object.keys(lines).length > 0);

/** What the server says came in of its one ingredient: a pack may hold something else by now. */
const cameIn = (made: Purchase, unit: BaseUnit): string =>
  qtyText(micro(made.lines[0]?.qty_base) ?? 0n, unit);

type Open =
  | { kind: 'see'; id: string; name: string }
  | { kind: 'refused'; says: string }
  | { kind: 'twin'; purchase: Purchase }
  | { kind: 'cancel'; order: PurchaseOrder };

/**
 * Agregar (#2070): what comes in. Of an order, all of it or a part; with no order; or with the
 * supplier's invoice. Stock only goes up here. Who may only read (`purchasing.read`) sees the
 * orders and the purchases.
 */
export function AddPanel({
  access,
  place,
  items,
  ingredients,
  start = { orders: {}, loose: NO_GOODS },
  onSaved,
  onReview,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  items: readonly Item[];
  ingredients: readonly Ingredient[];
  /** What was typed when an invoice took the place of the page. */
  start?: Typing | undefined;
  /** The stock changed, or may have: read it again. */
  onSaved: () => void;
  /** An invoice was read: its review takes the place of the page. */
  onReview: (draft: Draft, typing: Typing) => void;
  onClose: () => void;
}) {
  const { api, onExpired, canReceive, canSpend } = access;
  const today = useBusinessDate();
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const [tab, setTab] = useState<Tab>('orders');
  const [orderId, setOrderId] = useState<string | null>(null);
  const [typed, setTyped] = useState(start.orders);
  const [loose, setLoose] = useState(start.loose);
  const [tried, setTried] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);
  const [reading, setReading] = useState(false);
  /** Said here when the panel stays open: it covers the notices of the page. */
  const [told, setTold] = useState<string | null>(null);
  const { saving, failure, doubt, send, forget } = useSendOnce(onExpired);
  const cancelling = useSendOnce(onExpired, INVENTORY_ES.errores.cancelarSinRespuesta);
  const { data, failed, reload, change } = useServerData<{
    orders: PurchaseOrder[];
    purchases: PurchaseSummary[];
  }>(
    async () => {
      // shortcut: every order and purchase of the branch, to search them here; ask by dates when a
      // branch has thousands.
      const query = { location_id: place };
      const [orders, purchases] = await Promise.all([
        api.listAll('listPurchaseOrders', { query }),
        api.listAll('listPurchases', { query }),
      ]);
      return { orders, purchases };
    },
    place,
    onExpired,
    INVENTORY_ES.errores.cargar,
  );
  const changed = () => {
    reload();
    onSaved();
  };

  const orders = orderList(data?.orders ?? []);
  const order = orders.find((o) => o.id === orderId);
  const linesOf = (o: PurchaseOrder) => arrivals(o, ingredients, typed[o.id]);
  const lines = order === undefined ? [] : linesOf(order);
  const since = before(today, NEAR_DAYS);
  const invoiced = withInvoice((data?.purchases ?? []).filter((p) => p.document_date >= since));
  const looseTyped = loose.qty !== '' || loose.paid !== '';
  const touched = (o: PurchaseOrder) => linesOf(o).some((l) => l.touched);
  /** Something typed for an order (other than `but`) is not saved, also when they are not read. */
  const ordersTyped = (but?: string) =>
    Object.entries(typed).some(([id, changes]) => {
      const o = orders.find((x) => x.id === id);
      return id !== but && (o === undefined ? Object.keys(changes).length > 0 : touched(o));
    });
  // read again, it says by itself whether it was cancelled
  const unsure = cancelling.doubt && order?.status === 'pending';
  const came = lines.filter(({ now, goods }) => (toBase(goods, now.qty, now.unit) ?? 0n) > 0n);
  const nothing = came.length === 0 && lines.every((l) => l.bad.qty !== true);

  /** Back at the list, the focus goes to the order it came from. */
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (orderId !== null) last.current = orderId;
    else if (last.current !== null) {
      document.getElementById(`${formId}-${last.current}`)?.focus();
      last.current = null;
    }
  }, [orderId, formId]);

  /** Saved: the panel closes, unless something else typed in it is not saved yet. */
  const done = (others: boolean, says: string, id: string): 'stay' | undefined => {
    onSaved();
    if (!others) {
      sayWithUndo(
        says,
        INVENTORY_ES.avisos.llegadaDeshecha,
        () => api.call('reversePurchase', { path: { id } }),
        onSaved,
        id,
      );
      onClose();
      return undefined;
    }
    setTried(false);
    setOrderId(null);
    setTold(says);
    reload();
    return 'stay';
  };
  /** To another order or tab: what was said was about the one before. */
  const go = (id: string | null, to: Tab = tab) => {
    setTried(false);
    forget();
    cancelling.forget();
    setTold(null);
    setOrderId(id);
    setTab(to);
  };
  const missed = () => {
    setTried(true);
    requestAnimationFrame(() => {
      form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
    });
  };

  // the price that has to be typed again; any other failure leaves nothing to correct
  useEffect(() => {
    if (!saving && failure !== null) {
      form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
    }
  }, [saving, failure]);

  const receive = (of: PurchaseOrder) => {
    setTold(null);
    if (came.length === 0 || lines.some((l) => l.bad.qty === true || l.bad.paid === true)) {
      missed();
      return;
    }
    const others = looseTyped || ordersTyped(of.id);
    const body = {
      lines: came.map(({ line, now }) => ({
        line_id: line.id,
        qty: wire(micro(now.qty) ?? 0n),
        unit: wireUnit(now.unit),
        paid: typedCents(now.paid) ?? centavos(0),
        includes_iva: now.iva,
      })),
    };
    const one = came.length === 1 ? came[0] : undefined;
    send(
      (idempotencyKey) =>
        api
          .call('receivePurchaseOrder', { path: { id: of.id }, body, idempotencyKey })
          .catch((error: unknown) => {
            if (refused(error)) reload(); // it came whole, or was cancelled, on another tablet
            throw error;
          }),
      (made) => {
        const says =
          one === undefined
            ? T.varios(came.length)
            : INVENTORY_ES.avisos.llegadaGuardada(
                cameIn(made, one.line.base_unit),
                one.line.ingredient_name,
              );
        setTyped((t) => ({ ...t, [of.id]: {} }));
        // what it says is still to come is old: it comes back when it is read again
        change((d) => ({ ...d, orders: d.orders.filter((o) => o.id !== of.id) }));
        return done(others, says, made.id);
      },
      async () => {
        const now = await api.call('getPurchaseOrder', { path: { id: of.id } });
        const says = cameMeanwhile(of, now);
        if (says === null) return;
        change((d) => ({ ...d, orders: d.orders.map((o) => (o.id === of.id ? now : o)) }));
        onSaved();
        const repay = arrivals(now, ingredients, typed[of.id]).some((l) => l.repay);
        if (repay) setTried(true);
        throw new Changed(repay ? `${says} ${O.pagoDelResto}` : says);
      },
    );
  };

  const receiveLoose = () => {
    setTold(null);
    const { item, base, cents, iva } = looseSays(loose, items);
    if (item === null || base === null || cents === null) {
      missed();
      return;
    }
    const body = {
      location_id: place,
      ingredient_id: item.id,
      qty: wire(micro(loose.qty) ?? 0n),
      unit: wireUnit(loose.unit),
      paid: cents,
      includes_iva: iva,
    };
    send(
      (idempotencyKey) => api.call('createReceipt', { body, idempotencyKey }),
      (made) => {
        const says = INVENTORY_ES.avisos.llegadaGuardada(cameIn(made, item.unit), item.name);
        setLoose(NO_GOODS);
        return done(ordersTyped(), says, made.id);
      },
    );
  };

  const read = async (file: File) => {
    setReading(true);
    try {
      const answer = await api.call('importPurchaseCfdi', {
        body: { location_id: place, file },
        timeoutMs: SLOW_MS,
      });
      const { purchase } = answer;
      if (answer.already_saved === true) {
        setOpen({ kind: 'twin', purchase });
      } else {
        const [all, categories] = await Promise.all([
          api.listAll('listIngredients'),
          canSpend ? api.listAll('listExpenseCategories') : [],
        ]);
        const draft: Draft = {
          place,
          purchase,
          warnings: answer.warnings ?? [],
          lastMethod: answer.last_payment_method ?? null,
          ingredients: all.filter((i) => i.is_prepared !== true && i.is_active !== false),
          categories: orderCategories(categories),
          saved: null,
        };
        onReview(draft, { orders: typed, loose });
      }
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else {
        const said = isApiError(error) && !error.unreachable;
        setOpen({ kind: 'refused', says: said ? error.messageEs : INVENTORY_ES.errores.cargar });
      }
    }
    setReading(false);
  };
  const xml = (label: string, look: string) => (
    <ChooseXml label={label} look={look} busy={reading} onFile={(file) => void read(file)} />
  );

  const close = () => {
    setOpen(null);
  };
  const receives =
    canReceive && (order === undefined ? tab === 'loose' : order.status === 'pending');
  const loading = (data === null || failed !== null) && <Loading failed={failed} reload={reload} />;
  const list = (
    <>
      {loading}
      {data !== null && orders.length === 0 && <p className="inv-empty">{O.vacio}</p>}
      <ul className="inv-list" aria-label={P.a11y.pedidos}>
        {orders.map((o) => (
          <li key={o.id}>
            <button
              type="button"
              id={`${formId}-${o.id}`}
              className="inv-row is-order"
              onClick={() => {
                go(o.id);
              }}
            >
              <span>
                <b>{o.supplier_name ?? P.pedir.sinProveedor}</b>{' '}
                <small>
                  {dayText(businessDay(o.created_at), today)}, {O.insumos(o.lines.length)}
                </small>
              </span>{' '}
              <span className={o.status === 'pending' ? 'inv-badge' : 'inv-badge is-off'}>
                {O.estados[o.status]}
              </span>
              <Icon name="open" />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
  return (
    <>
      <SlidePanel
        title={
          order !== undefined
            ? (order.supplier_name ?? P.pedir.sinProveedor)
            : canReceive
              ? T.titulo
              : P.titulo
        }
        dirty={looseTyped || ordersTyped() || doubt || unsure}
        busy={saving || reading}
        onClose={() => {
          if (doubt || unsure) onSaved();
          onClose();
        }}
        {...((receives || failure !== null) && {
          footer: (
            <>
              {(failure !== null || unsure || (tried && order !== undefined && nothing)) && (
                <p className="field-error" role="alert">
                  {failure ?? (unsure ? cancelling.failure : T.nada)}
                </p>
              )}
              {receives && order !== undefined && (
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={saving || doubt}
                  onClick={() => {
                    if (!unsure) cancelling.forget();
                    setOpen({ kind: 'cancel', order });
                  }}
                >
                  {O.cancelar}
                </button>
              )}
              {receives && (
                <button
                  type="submit"
                  form={formId}
                  className="btn btn-primary"
                  aria-busy={saving}
                  disabled={saving || unsure}
                >
                  {saving && <Spinner />}
                  {saving ? INVENTORY_ES.shell.guardando : T.guardar}
                </button>
              )}
            </>
          ),
        })}
      >
        {/* `inventory` again: the picture that slides out is outside the page */}
        <form
          id={formId}
          ref={form}
          className="inventory purchasing"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!receives) return;
            if (order !== undefined) receive(order);
            else receiveLoose();
          }}
        >
          <fieldset className="inv-panel" disabled={saving || doubt || unsure || reading}>
            {told !== null && <Told says={told} />}
            {order !== undefined ? (
              <Arrivals
                order={order}
                lines={lines}
                invoiced={invoiced}
                today={today}
                tried={tried}
                receives={canReceive}
                onChange={(lineId, next) => {
                  setTyped((t) => {
                    const mine = t[order.id] ?? {};
                    const line = { ...mine[lineId], ...next };
                    return { ...t, [order.id]: { ...mine, [lineId]: line } };
                  });
                }}
                onBack={() => {
                  go(null);
                }}
              />
            ) : (
              <SlideTabs
                label={P.a11y.maneras}
                options={TABS.filter((t) => canReceive || t.value !== 'loose')}
                value={tab}
                onChange={(next) => {
                  go(null, next);
                }}
              >
                <div className="inv-panel buy-tab">
                  {tab === 'orders' && list}
                  {tab === 'loose' && (
                    <Loose
                      goods={loose}
                      items={items}
                      invoiced={invoiced}
                      today={today}
                      tried={tried}
                      onChange={setLoose}
                    />
                  )}
                  {tab === 'bought' && (
                    <>
                      {canReceive && xml(P.subir, 'btn-outline')}
                      {loading}
                      {data !== null && (
                        <Bought
                          purchases={data.purchases}
                          today={today}
                          onSee={(p) => {
                            setOpen({ kind: 'see', id: p.id, name: nameOf(p) });
                          }}
                        />
                      )}
                    </>
                  )}
                </div>
              </SlideTabs>
            )}
          </fieldset>
        </form>
      </SlidePanel>
      {open?.kind === 'see' && (
        <PurchaseSheet
          key={open.id}
          access={access}
          id={open.id}
          name={open.name}
          onChanged={changed}
          onClose={close}
        />
      )}
      {(open?.kind === 'refused' || open?.kind === 'twin') && (
        <FormSheet
          title={P.subir}
          failure={open.kind === 'refused' ? open.says : null}
          onClose={() => {
            if (!reading) close();
          }}
        >
          {open.kind === 'twin' && (
            <div className="inv-note buy-note" role="alert">
              <b>{P.repetida}</b>
              <p>{P.repetidaTexto(savedOn(open.purchase), pesos(open.purchase.total))}</p>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => {
                  setOpen({ kind: 'see', id: open.purchase.id, name: nameOf(open.purchase) });
                }}
              >
                {P.verCompra}
              </button>
            </div>
          )}
          <div className="buy-again">
            {xml(P.otroArchivo, open.kind === 'twin' ? 'btn-outline' : 'btn-primary')}
          </div>
        </FormSheet>
      )}
      {open?.kind === 'cancel' && order?.id === open.order.id && order.status === 'pending' && (
        <FormSheet
          title={O.cancelarTitulo}
          main={O.si}
          second={
            <button
              type="button"
              className="btn btn-outline"
              disabled={cancelling.saving || cancelling.doubt}
              onClick={close}
            >
              {O.no}
            </button>
          }
          saving={cancelling.saving}
          failure={cancelling.failure}
          onSubmit={() => {
            const { id } = open.order;
            cancelling.send(
              () =>
                api.call('cancelPurchaseOrder', { path: { id } }).catch((error: unknown) => {
                  reload(); // it may be cancelled, or another tablet received it
                  throw error;
                }),
              (now) => {
                change((d) => ({ ...d, orders: d.orders.map((o) => (o.id === id ? now : o)) }));
                setTyped((t) => ({ ...t, [id]: {} }));
                setTold(O.cancelado);
                setOrderId(null);
                close();
                return 'stay';
              },
            );
          }}
          onClose={close}
        >
          <p>{O.cancelarTexto}</p>
        </FormSheet>
      )}
    </>
  );
}
