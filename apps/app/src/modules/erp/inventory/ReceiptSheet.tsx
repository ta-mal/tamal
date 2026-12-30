import { useState } from 'react';
import { newIdempotencyKey } from '@tamal/api-client';
import { useServerData } from '../../admin/kit';
import { useBusinessDate } from '../finance/businessDay';
import { NEAR_DAYS, originOf, withInvoice } from '../purchasing/purchases';
import { INVENTORY_ES as T } from './inventoryStrings';
import {
  before,
  Amount,
  Choose,
  dayText,
  Field,
  FormSheet,
  type InventoryAccess,
  Num,
  sayWithUndo,
  useSave,
} from './kit';
import {
  big,
  bigCost,
  boughtBy,
  type Item,
  micro,
  netCost,
  haveText,
  qtyText,
  toBase,
  typedCents,
  wire,
  wireUnit,
} from './rules';

/** "Llegó mercancía": what came, how much and what was paid for it. */
export function ReceiptSheet({
  access,
  place,
  items,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  items: readonly Item[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const [id, setId] = useState<string | null>(null);
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState('');
  const [paid, setPaid] = useState('');
  const [box, setBox] = useState<boolean | null>(null);
  const [tried, setTried] = useState(false);
  // One key per window: a retry of the same goods never adds them twice.
  const [key] = useState(newIdempotencyKey);
  const { saving, failure, save } = useSave(onExpired);

  // Only a hint: while it loads, or if it fails, the goods can be typed all the same.
  const today = useBusinessDate();
  const { data: invoiced } = useServerData(
    async () =>
      withInvoice(
        await api.listAll('listPurchases', {
          query: { location_id: place, status: 'confirmed', start: before(today, NEAR_DAYS) },
        }),
      ),
    place,
    onExpired,
    T.errores.cargar,
  );

  const item = items.find((i) => i.id === id) ?? null;
  const already = invoiced?.filter((c) => c.ingredientId === id);
  const iva = box ?? item?.ingredient.buys_with_iva ?? false;
  const base = item === null ? null : toBase(item.ingredient, qty, unit);
  const cents = typedCents(paid);
  const some = base !== null && base > 0n;

  const submit = () => {
    setTried(true);
    if (item === null || !some || cents === null) return;
    save(async () => {
      const made = await api.call('createReceipt', {
        body: {
          location_id: place,
          ingredient_id: item.id,
          qty: wire(micro(qty) ?? 0n),
          unit: wireUnit(unit),
          paid: cents,
          includes_iva: iva,
        },
        idempotencyKey: key,
      });
      sayWithUndo(
        T.avisos.llegadaGuardada(qtyText(base, item.unit), item.name),
        T.avisos.llegadaDeshecha,
        () => api.call('reversePurchase', { path: { id: made.id } }),
        onSaved,
        made.id,
      );
      onSaved();
      onClose();
    });
  };

  const was = item?.ingredient.current_cost;
  return (
    <FormSheet
      title={T.llego.titulo}
      main={T.llego.guardar}
      dirty={qty !== '' || paid !== ''}
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
    >
      <Choose
        label={T.llego.insumo}
        find={T.llego.buscar}
        choices={items.map((i) => ({ ...i, detail: haveText(i.have, i.unit) }))}
        chosen={item}
        onPick={(next) => {
          setId(next);
          setQty('');
          setBox(null);
          setUnit(big(items.find((i) => i.id === next)?.unit ?? 'pza'));
        }}
        error={tried && item === null ? T.errores.insumo : undefined}
      />
      {item !== null && (
        <>
          {already?.map((came) => (
            <div key={came.purchase.id} className="inv-note" role="status">
              <b>{T.llego.yaEntro(qtyText(came.qty, item.unit))}</b>
              <p>
                {T.llego.yaEntroTexto(
                  originOf(came.purchase),
                  came.purchase.supplier_name ?? null,
                  dayText(came.purchase.document_date, today).toLowerCase(),
                )}
              </p>
            </div>
          ))}
          <Field label={T.llego.cantidad} error={tried && !some ? T.errores.cantidad : undefined}>
            <Amount
              label={T.llego.cantidad}
              units={boughtBy(item.ingredient)}
              unit={unit}
              onUnit={setUnit}
              value={qty}
              onValue={setQty}
              invalid={tried && !some}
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
                value={paid}
                onValue={setPaid}
                invalid={tried && cents === null}
              />
            </span>
          </Field>
          <label className="inv-check">
            <input
              type="checkbox"
              checked={iva}
              onChange={(e) => {
                setBox(e.target.checked);
              }}
            />
            <span>
              <b>{T.llego.iva}</b>
              <small>{T.llego.ivaAyuda}</small>
            </span>
          </label>
          {some && cents !== null && cents > 0 && (
            <p className="inv-result" role="status">
              <b>{T.llego.saleA(netCost(cents, iva, base, item.unit), big(item.unit))}</b>
              {was != null && <span>{T.llego.antes(bigCost(was, item.unit), big(item.unit))}</span>}
            </p>
          )}
        </>
      )}
    </FormSheet>
  );
}
