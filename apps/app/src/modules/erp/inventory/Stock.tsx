import { useState } from 'react';
import type { Ingredient, StockItem } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { useServerData } from '../../admin/kit';
import { Count } from './Count';
import { hasDraft } from './countDraft';
import { ImportSheet } from './ImportSheet';
import { IngredientSheet } from './IngredientSheet';
import { INVENTORY_ES as T } from './inventoryStrings';
import { costText, Find, Loading, Mark, type SectionProps } from './kit';
import { ReceiptSheet } from './ReceiptSheet';
import { type Item, matches, qtyText, stockItems } from './rules';
import { WasteSheet } from './WasteSheet';

type Open = { kind: 'receipt' | 'waste' | 'new' | 'import' } | { kind: 'item'; id: string };

/** Insumos: how much is left of what is bought, low ones first. */
export function Stock({ access, place, tabs, picker, asked }: SectionProps) {
  const { api, onExpired, canSeeCosts, canWrite, canWaste, canReceive } = access;
  const [text, setText] = useState('');
  const [open, setOpen] = useState<Open | null>(
    asked === null ? null : { kind: 'item', id: asked },
  );
  const [counting, setCounting] = useState(() => asked === null && canWrite && hasDraft(place));
  const { data, failed, reload } = useServerData<{
    ingredients: Ingredient[];
    stock: StockItem[];
  }>(
    async () => {
      const [ingredients, stock] = await Promise.all([
        api.listAll('listIngredients'),
        api.listAll('listStock', { query: { location_id: place } }),
      ]);
      return { ingredients, stock };
    },
    place,
    onExpired,
    T.errores.cargar,
  );
  const items = data === null ? [] : stockItems(data.ingredients, data.stock, place);
  if (counting && data !== null) {
    return (
      <Count
        access={access}
        place={place}
        items={items}
        ingredients={data.ingredients}
        onSaved={reload}
        onClose={() => {
          setCounting(false);
        }}
      />
    );
  }
  const list = items.filter((i) => matches(i.name, text));
  const close = () => {
    setOpen(null);
  };
  const chosen = open?.kind === 'item' ? items.find((i) => i.id === open.id) : undefined;
  const opens = canWrite || canSeeCosts;
  const cells = (i: Item) => (
    <>
      <b>{i.name}</b> <Mark item={i} />{' '}
      <span className="mono inv-qty">{qtyText(i.have, i.unit)}</span>{' '}
      {canSeeCosts && <span className="inv-cost">{costText(i.ingredient)}</span>}
    </>
  );
  return (
    <>
      <header className="inv-top">
        {tabs}
        {(canReceive || canWaste || canWrite) && (
          <div className="inv-actions" role="group" aria-label={T.a11y.acciones}>
            {canReceive && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={data === null}
                onClick={() => {
                  setOpen({ kind: 'receipt' });
                }}
              >
                <Icon name="goodsIn" />
                {T.insumos.llego}
              </button>
            )}
            {canWaste && (
              <button
                type="button"
                className="btn btn-outline"
                disabled={data === null}
                onClick={() => {
                  setOpen({ kind: 'waste' });
                }}
              >
                <Icon name="trash" />
                {T.insumos.merma}
              </button>
            )}
            {canWrite && (
              <button
                type="button"
                className="btn btn-outline"
                disabled={items.length === 0}
                onClick={() => {
                  setCounting(true);
                }}
              >
                <Icon name="count" />
                {T.insumos.contar}
              </button>
            )}
          </div>
        )}
      </header>
      <div className="inv-tools">
        <Find label={T.insumos.buscar} value={text} onChange={setText} />
        {canWrite && (
          <button
            type="button"
            className="inv-new"
            aria-label={T.insumos.nuevo}
            disabled={data === null}
            onClick={() => {
              setOpen({ kind: 'new' });
            }}
          >
            <Icon name="plus" />
            <span>{T.insumos.nuevo}</span>
          </button>
        )}
        {canWrite && (
          <button
            type="button"
            className="inv-new is-text"
            disabled={data === null}
            onClick={() => {
              setOpen({ kind: 'import' });
            }}
          >
            <Icon name="upload" />
            <span>{T.importar.boton}</span>
          </button>
        )}
        {picker}
      </div>
      {(data === null || failed !== null) && <Loading failed={failed} reload={reload} />}
      {data !== null && items.length === 0 && (
        <div className="inv-empty">
          <b>{T.vacios.insumos}</b>
          {canWrite && <p>{T.vacios.insumosTexto}</p>}
        </div>
      )}
      {items.length > 0 && (
        <div className="inv-list">
          <p className="inv-cols" aria-hidden="true">
            <span>{T.insumos.colNombre}</span>
            <span>{T.insumos.colQueda}</span>
            {canSeeCosts && <span>{T.insumos.colCosto}</span>}
          </p>
          <ul aria-label={T.a11y.listaInsumos}>
            {list.map((i) => (
              <li key={i.id}>
                {opens ? (
                  <button
                    type="button"
                    className="inv-row"
                    onClick={() => {
                      setOpen({ kind: 'item', id: i.id });
                    }}
                  >
                    {cells(i)}
                  </button>
                ) : (
                  <div className="inv-row">{cells(i)}</div>
                )}
              </li>
            ))}
          </ul>
          {list.length === 0 && <p className="inv-empty">{T.vacios.sinResultados(text)}</p>}
        </div>
      )}
      {open?.kind === 'receipt' && (
        <ReceiptSheet
          access={access}
          place={place}
          items={items}
          onSaved={reload}
          onClose={close}
        />
      )}
      {open?.kind === 'waste' && data !== null && (
        <WasteSheet
          access={access}
          place={place}
          items={items}
          ingredients={data.ingredients}
          onSaved={reload}
          onClose={close}
        />
      )}
      {open?.kind === 'import' && data !== null && (
        <ImportSheet
          access={access}
          place={place}
          ingredients={data.ingredients}
          onSaved={reload}
          onClose={close}
        />
      )}
      {data !== null && (open?.kind === 'new' || chosen !== undefined) && (
        <IngredientSheet
          access={access}
          place={place}
          item={chosen ?? null}
          all={data.ingredients}
          onSaved={reload}
          onClose={close}
        />
      )}
    </>
  );
}
