import { useEffect, useRef, useState } from 'react';
import type { Ingredient, Purchase, PurchaseSummary, StockItem } from '@tamal/api-client';
import { isApiError } from '@tamal/api-client';
import { useShowBranch } from '../../../shell/branch';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { LocationPicker, useServerData } from '../../admin/kit';
import '../../pos/floor.css';
import { pesos } from '../costing/costing';
import { useBusinessDate } from '../finance/businessDay';
import '../inventory/inventory.css';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import {
  dateText,
  dayText,
  Find,
  FormSheet,
  type InventoryAccess,
  Loading,
} from '../inventory/kit';
import { ReceiptSheet } from '../inventory/ReceiptSheet';
import { matches, stockItems } from '../inventory/rules';
import { PurchaseSheet } from './PurchaseSheet';
import { nameOf, orderCategories, originOf } from './purchases';
import './purchasing.css';
import { PURCHASING_ES as T } from './purchasingStrings';
import { type Draft, Review, unfinishedAt } from './Review';

/** An invoice with a few hundred lines takes its time to go up and be read. */
const SLOW_MS = 60_000;

type Open =
  | { kind: 'receipt' }
  | { kind: 'see'; id: string; name: string }
  | { kind: 'refused'; says: string }
  | { kind: 'twin'; purchase: Purchase };

/** Compras (#202): what was bought, and a supplier's invoice turned into a purchase. */
export function PurchasingHome({
  access,
  canSpend,
}: {
  access: InventoryAccess;
  /** `finance.write`: a line can be saved as an expense. */
  canSpend: boolean;
}) {
  const [place, setPlace] = useState(access.locations[0]?.id ?? '');
  useShowBranch(access.locations.find((l) => l.id === place)?.name);
  if (place === '') return <p className="notice">{INVENTORY_ES.shell.sinSucursal}</p>;
  return (
    <div className="inventory purchasing">
      <Purchases key={place} access={access} canSpend={canSpend} place={place} onPlace={setPlace} />
    </div>
  );
}

function Purchases({
  access,
  canSpend,
  place,
  onPlace,
}: {
  access: InventoryAccess;
  canSpend: boolean;
  place: string;
  onPlace: (id: string) => void;
}) {
  const { api, onExpired, canReceive } = access;
  const today = useBusinessDate();
  const [text, setText] = useState('');
  const [open, setOpen] = useState<Open | null>(null);
  const [draft, setDraft] = useState<Draft | null>(() => (canReceive ? unfinishedAt(place) : null));
  const [reading, setReading] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  const { data, failed, reload } = useServerData<{
    purchases: PurchaseSummary[];
    ingredients: Ingredient[];
    stock: StockItem[];
  }>(
    async () => {
      // shortcut: every purchase of the branch, to search them here; ask by dates when a branch
      // has thousands.
      const [purchases, ingredients, stock] = await Promise.all([
        api.listAll('listPurchases', { query: { location_id: place } }),
        canReceive ? api.listAll('listIngredients') : [],
        canReceive ? api.listAll('listStock', { query: { location_id: place } }) : [],
      ]);
      return { purchases: purchases.filter((p) => p.status !== 'draft'), ingredients, stock };
    },
    place,
    onExpired,
    INVENTORY_ES.errores.cargar,
  );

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
        const [ingredients, categories] = await Promise.all([
          api.listAll('listIngredients'),
          canSpend ? api.listAll('listExpenseCategories') : [],
        ]);
        setOpen(null);
        setDraft({
          place,
          purchase,
          warnings: answer.warnings ?? [],
          lastMethod: answer.last_payment_method ?? null,
          ingredients: ingredients.filter((i) => i.is_prepared !== true && i.is_active !== false),
          categories: orderCategories(categories),
          saved: null,
        });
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

  // The review took the place of the list: when it goes, the focus comes back to its button.
  const reviewed = useRef(false);
  useEffect(() => {
    if (draft === null && reviewed.current) actions.current?.querySelector('button')?.focus();
    reviewed.current = draft !== null;
  }, [draft]);

  if (draft !== null) {
    return (
      <Review
        key={draft.purchase.id}
        access={access}
        draft={draft}
        onSaved={reload}
        onClose={() => {
          setDraft(null);
        }}
      />
    );
  }

  const all = data?.purchases ?? [];
  const list = all.filter((p) =>
    matches([nameOf(p), originOf(p), ...(p.ingredient_names ?? [])].join(' '), text),
  );
  const close = () => {
    setOpen(null);
  };
  const see = (p: Purchase | PurchaseSummary) => {
    setOpen({ kind: 'see', id: p.id, name: nameOf(p) });
  };
  const choose = (label: string, look: string) => (
    <ChooseXml label={label} look={look} busy={reading} onFile={(file) => void read(file)} />
  );
  return (
    <>
      <header className="inv-top">
        {/* the module's own heading says it to a screen reader */}
        <p className="buy-title" aria-hidden="true">
          {T.titulo}
        </p>
        {canReceive && (
          <div className="inv-actions" role="group" aria-label={T.a11y.acciones} ref={actions}>
            {choose(T.subir, 'btn-primary')}
            <button
              type="button"
              className="btn btn-outline"
              disabled={data === null}
              onClick={() => {
                setOpen({ kind: 'receipt' });
              }}
            >
              <Icon name="goodsIn" />
              {T.llego}
            </button>
          </div>
        )}
      </header>
      <div className="inv-tools">
        <Find label={T.buscar} value={text} onChange={setText} />
        <LocationPicker
          locations={access.locations}
          value={place}
          disabled={reading}
          onChange={onPlace}
        />
      </div>
      {(data === null || failed !== null) && <Loading failed={failed} reload={reload} />}
      {data !== null && all.length === 0 && (
        <div className="inv-empty">
          <b>{T.vacio}</b>
          {canReceive && <p>{T.vacioTexto}</p>}
        </div>
      )}
      {all.length > 0 && (
        <div className="inv-list">
          <p className="inv-cols is-buy" aria-hidden="true">
            <span>{T.colCompra}</span>
            <span>{T.colFecha}</span>
            <span>{T.colTotal}</span>
          </p>
          <ul aria-label={T.a11y.lista}>
            {list.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="inv-row is-buy"
                  onClick={() => {
                    see(p);
                  }}
                >
                  <span>
                    <b>{nameOf(p)}</b> <small>{originOf(p)}</small>{' '}
                    {p.status === 'reversed' && (
                      <span className="inv-badge is-off">{T.cancelar.marca}</span>
                    )}
                  </span>{' '}
                  <span className="buy-when">{dayText(p.document_date, today)}</span>{' '}
                  {p.status === 'reversed' ? (
                    <s className="mono inv-qty">{pesos(p.total)}</s>
                  ) : (
                    <span className="mono inv-qty">{pesos(p.total)}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {list.length === 0 && (
            <p className="inv-empty">{INVENTORY_ES.vacios.sinResultados(text)}</p>
          )}
        </div>
      )}
      {open?.kind === 'receipt' && data !== null && (
        <ReceiptSheet
          access={access}
          place={place}
          items={stockItems(data.ingredients, data.stock, place)}
          onSaved={reload}
          onClose={close}
        />
      )}
      {open?.kind === 'see' && (
        <PurchaseSheet
          key={open.id}
          access={access}
          id={open.id}
          name={open.name}
          onChanged={reload}
          onClose={close}
        />
      )}
      {(open?.kind === 'refused' || open?.kind === 'twin') && (
        <FormSheet
          title={T.subir}
          failure={open.kind === 'refused' ? open.says : null}
          onClose={() => {
            if (!reading) close();
          }}
        >
          {open.kind === 'twin' && (
            <div className="inv-note buy-note" role="alert">
              <b>{T.repetida}</b>
              <p>{T.repetidaTexto(savedOn(open.purchase), pesos(open.purchase.total))}</p>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => {
                  see(open.purchase);
                }}
              >
                {T.verCompra}
              </button>
            </div>
          )}
          <div className="buy-again">
            {choose(T.otroArchivo, open.kind === 'twin' ? 'btn-outline' : 'btn-primary')}
          </div>
        </FormSheet>
      )}
    </>
  );
}

const LOCAL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' });
/** The day it was saved, not the invoice's own. */
const savedOn = (p: Purchase): string =>
  dateText(p.confirmed_at == null ? p.document_date : LOCAL_DAY.format(new Date(p.confirmed_at)));

/** The system's own picker, .xml only. */
function ChooseXml({
  label,
  look,
  busy,
  onFile,
}: {
  label: string;
  look: string;
  busy: boolean;
  onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".xml,text/xml,application/xml"
        hidden
        data-testid="invoice-file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file !== undefined && !busy) onFile(file);
          e.target.value = ''; // the same file can be chosen again
        }}
      />
      <button
        type="button"
        className={`btn ${look}`}
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        {busy ? <Spinner /> : <Icon name="upload" />}
        {busy ? INVENTORY_ES.shell.cargando : label}
      </button>
    </>
  );
}
