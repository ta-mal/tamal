import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { SlidePanel } from '../../../ui/SlidePanel';
import { SlideTabs } from '../../../ui/SlideTabs';
import { useServerData } from '../../admin/kit';
import { pesos } from '../costing/costing';
import { useBusinessDate } from '../finance/businessDay';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import {
  Changed,
  Choose,
  type InventoryAccess,
  Loading,
  refused,
  useSendOnce,
} from '../inventory/kit';
import { haveText, type Item, micro, qtyText, toBase, wire, wireUnit } from '../inventory/rules';
import { ShareSheet } from '../ShareSheet';
import { HowMuch } from './HowMuch';
import {
  type Ask,
  askedMeanwhile,
  blank,
  comingOf,
  markShared,
  type Seller,
  sellersOf,
  sharedOn,
  shareText,
  totalOf,
  type Typed,
} from './orders';
import { Told } from './Told';
import { PURCHASING_ES } from './purchasingStrings';
import './purchasing.css';

const T = PURCHASING_ES.pedir;
const A = PURCHASING_ES.a11y;
/** The pill of what nobody says who sells. */
const NOBODY = 'none';
const keyOf = (s: Seller) => s.id ?? NOBODY;

/** Pedir (#2070): an order to one supplier, with what is missing already written. It moves no
 * stock: that is for when it comes. */
export function OrderPanel({
  access,
  place,
  items,
  onChanged,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  items: readonly Item[];
  /** What is on its way changed, and the stock may have too: read it again. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const today = useBusinessDate();
  const form = useId();
  const [at, setAt] = useState<string | null>(null);
  /** By supplier and then by ingredient: going to another supplier loses nothing. */
  const [typed, setTyped] = useState<Readonly<Record<string, Readonly<Record<string, Typed>>>>>({});
  const [told, setTold] = useState<string | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const { saving, failure, doubt, send, forget } = useSendOnce(onExpired);
  const read = async () => {
    const query = { location_id: place };
    const [suggestions, suppliers, orders] = await Promise.all([
      api.call('getReorderSuggestions', { query }),
      api.listAll('listSuppliers'),
      api.listAll('listPurchaseOrders', { query: { ...query, status: 'pending' } }),
    ]);
    return { suggestions, suppliers, orders };
  };
  const { data, failed, reload, change } = useServerData(
    read,
    place,
    onExpired,
    INVENTORY_ES.errores.cargar,
  );

  const coming = comingOf(data?.orders ?? []);
  const rowsOf = (s: Seller) => {
    // picked here, or typed before somebody else changed what is missing
    const more = Object.keys(typed[keyOf(s)] ?? {}).flatMap((id): Ask[] => {
      const item = items.find((i) => i.id === id);
      if (item === undefined || s.asks.some((a) => a.item.id === id)) return [];
      return [blank(item)];
    });
    return [...s.asks, ...more].map((ask) => ({
      ...ask,
      now: typed[keyOf(s)]?.[ask.item.id] ?? ask.start,
    }));
  };
  const onTheWay = (item: Item) => {
    const qty = coming.get(item.id) ?? 0n;
    return qty > 0n ? qtyText(qty, item.unit) : null;
  };
  const touched = (s: Seller) =>
    rowsOf(s).some(({ start, now }) => now.qty !== start.qty || now.unit !== start.unit);
  const listed = data === null ? [] : sellersOf(data.suggestions, data.suppliers, items);
  const names = useRef(new Map<string, string>());
  for (const s of listed) names.current.set(keyOf(s), s.name);
  /** Archived meanwhile: they stay while something typed for them is not saved. */
  const archived = [...names.current]
    .filter(([key]) => !listed.some((s) => keyOf(s) === key))
    .map(([id, name]): Seller => ({ id, name, asks: [] }))
    .filter(touched);
  const sellers = [...listed, ...archived];
  // one that is gone does not leave its place to another by itself
  const seller = at === null ? sellers[0] : sellers.find((s) => keyOf(s) === at);
  const rows = seller === undefined ? [] : rowsOf(seller);
  const chosen = rows
    .filter(({ item, now }) => (toBase(item.ingredient, now.qty, now.unit) ?? 0n) > 0n)
    .map(({ item, now }) => ({ item, ...now }));
  const total = totalOf(chosen);

  const submit = () => {
    if (seller === undefined || chosen.length === 0) return;
    const mine = keyOf(seller);
    setAt(mine);
    setTold(null);
    const others = sellers.some((s) => keyOf(s) !== mine && touched(s));
    const body = {
      location_id: place,
      supplier_id: seller.id,
      lines: chosen.map(({ item, qty, unit }) => ({
        ingredient_id: item.id,
        qty: wire(micro(qty) ?? 0n),
        unit: wireUnit(unit),
      })),
    };
    send(
      (idempotencyKey) =>
        api.call('createPurchaseOrder', { body, idempotencyKey }).catch((error: unknown) => {
          if (refused(error)) reload(); // a supplier or an ingredient archived meanwhile
          throw error;
        }),
      (made) => {
        const says = T.hecho(seller.id === null ? null : seller.name);
        if (!others) {
          toast.success(says);
          onClose();
          return undefined;
        }
        setTold(says); // the panel covers the notices of the page
        // what was asked for is not proposed again
        const asked = new Set(made.lines.map((l) => l.ingredient_id));
        change((d) => ({
          ...d,
          orders: [...d.orders, made],
          suggestions: {
            ...d.suggestions,
            groups: d.suggestions.groups.map((g) => ({
              ...g,
              lines: g.lines.filter((l) => !asked.has(l.ingredient_id)),
            })),
          },
        }));
        setTyped((t) => ({ ...t, [mine]: {} }));
        return 'stay';
      },
      async () => {
        const now = await read();
        const says = askedMeanwhile(
          coming,
          comingOf(now.orders),
          chosen.map((c) => c.item),
        );
        if (says === null) return;
        change(() => now);
        onChanged();
        throw new Changed(says);
      },
    );
  };

  const greeting = data?.suggestions.groups[0]?.share_text_es.split('\n')[0] ?? T.saludo;
  return (
    <>
      <SlidePanel
        title={T.titulo}
        dirty={sellers.some(touched) || doubt}
        busy={saving}
        onClose={onClose}
        footer={
          <>
            {failure !== null && (
              <p className="field-error" role="alert">
                {failure}
              </p>
            )}
            <button
              type="button"
              className="btn btn-outline"
              disabled={saving || chosen.length === 0}
              onClick={() => {
                setSharing(shareText(greeting, chosen));
              }}
            >
              <Icon name="share" />
              {T.compartir}
            </button>
            <button
              type="submit"
              form={form}
              className="btn btn-primary"
              aria-busy={saving}
              disabled={saving || chosen.length === 0}
            >
              {saving && <Spinner />}
              {saving ? INVENTORY_ES.shell.guardando : T.guardar}
            </button>
          </>
        }
      >
        {/* `inventory` again: the picture that slides out is outside the page */}
        <form
          id={form}
          className="inventory purchasing"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {(data === null || failed !== null) && <Loading failed={failed} reload={reload} />}
          {data !== null && (
            <fieldset className="inv-panel" disabled={saving || doubt}>
              {told !== null && <Told says={told} />}
              <SlideTabs
                label={A.proveedores}
                options={sellers.map((s) => ({ value: keyOf(s), label: s.name }))}
                value={seller === undefined ? null : keyOf(seller)}
                onChange={(next) => {
                  forget();
                  setTold(null);
                  setAt(next);
                }}
              />
              {seller !== undefined && (
                <>
                  {rows.length > 0 && (
                    <ul className="buy-rows" aria-label={A.insumos}>
                      {rows.map(({ item, now }) => (
                        <li key={item.id}>
                          <span>
                            <b>{item.name}</b>
                            <small>
                              {T.detalle(
                                item.have < 0n ? null : qtyText(item.have, item.unit),
                                item.max === null ? null : qtyText(item.max, item.unit),
                                onTheWay(item),
                              )}
                            </small>
                          </span>
                          <HowMuch
                            name={item.name}
                            goods={item.ingredient}
                            value={now}
                            onChange={(next) => {
                              const mine = keyOf(seller);
                              setTyped((t) => ({ ...t, [mine]: { ...t[mine], [item.id]: next } }));
                            }}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                  <Choose
                    key={`${keyOf(seller)} ${String(rows.length)}`}
                    waits
                    label={T.otro}
                    find={INVENTORY_ES.insumos.buscar}
                    choices={items
                      .filter((i) => !rows.some((r) => r.item.id === i.id))
                      .map((i) => ({ ...i, detail: haveText(i.have, i.unit) }))}
                    chosen={null}
                    error={undefined}
                    onPick={(id) => {
                      const item = items.find((i) => i.id === id);
                      if (item === undefined) return;
                      const mine = keyOf(seller);
                      const { start } = blank(item);
                      setTyped((t) => ({ ...t, [mine]: { ...t[mine], [item.id]: start } }));
                    }}
                  />
                  {(total !== null || sharedOn(place, seller.id) === today) && (
                    <p className="buy-about">
                      {total !== null && (
                        <span>
                          {T.total} <b className="mono">{pesos(total)}</b>
                        </span>
                      )}
                      {sharedOn(place, seller.id) === today && (
                        <span className="is-shared">
                          <Icon name="check" />
                          {T.compartido}
                        </span>
                      )}
                    </p>
                  )}
                </>
              )}
            </fieldset>
          )}
        </form>
      </SlidePanel>
      {sharing !== null && seller !== undefined && (
        <ShareSheet
          text={sharing}
          onClose={() => {
            setSharing(null);
          }}
          onShared={() => {
            markShared(place, seller.id, today);
          }}
        />
      )}
    </>
  );
}
