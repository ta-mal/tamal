import { useEffect, useRef, useState } from 'react';
import type { Ingredient, StockItem } from '@tamal/api-client';
import { GrowBar } from '../../../ui/GrowBar';
import { Icon } from '../../../ui/Icon';
import { SlideTabs } from '../../../ui/SlideTabs';
import { useServerData } from '../../admin/kit';
import { AddPanel, type Typing, wasTyped } from '../purchasing/AddPanel';
import { OrderPanel } from '../purchasing/OrderPanel';
import { PURCHASING_ES } from '../purchasing/purchasingStrings';
import { type Draft, Review, unfinishedAt } from '../purchasing/Review';
import { Count } from './Count';
import { hasDraft } from './countDraft';
import { ImportSheet } from './ImportSheet';
import { IngredientPanel } from './IngredientPanel';
import { INVENTORY_ES as T } from './inventoryStrings';
import { Find, Loading, Mark, Qty, type SectionProps } from './kit';
import { NewIngredientPanel } from './NewIngredientPanel';
import { barOf, type Item, type Level, levelOf, matches, stockItems } from './rules';
import { WasteSheet } from './WasteSheet';

const FILTERS = ['all', 'low', 'under', 'count'] as const;
type Filter = (typeof FILTERS)[number];

const COLORS: Record<Level, string> = {
  ok: 'var(--level-ok)',
  low: 'var(--level-low)',
  under: 'var(--level-out)',
  count: 'var(--level-out)',
};

/** Full is the maximum and the line is the minimum; nothing for one with no maximum. */
function LevelBar({ item }: { item: Item }) {
  const bar = barOf(item);
  if (bar === null) return null;
  const { value, ...rest } = bar;
  return (
    <span className="inv-level">
      <GrowBar parts={[{ id: 'have', value, color: COLORS[levelOf(item)] }]} {...rest} />
    </span>
  );
}

type Open = { kind: 'order' | 'add' | 'waste' | 'new' | 'import' } | { kind: 'item'; id: string };

/** Insumos: how much is left of what is bought against its minimum and maximum, low ones first. */
export function Stock({ access, place, tabs, picker, asked }: SectionProps) {
  const { api, onExpired, canSeeCosts, canWrite, canWaste, canReceive, canOrder } = access;
  const [text, setText] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<Open | null>(
    asked === null ? null : { kind: 'item', id: asked },
  );
  const [counting, setCounting] = useState(() => asked === null && canWrite && hasDraft(place));
  const [draft, setDraft] = useState<Draft | null>(() =>
    asked === null && canReceive ? unfinishedAt(place) : null,
  );
  const [typing, setTyping] = useState<Typing>();
  // The review of an invoice took the place of the page: the focus comes back to where it began.
  const add = useRef<HTMLButtonElement>(null);
  const reviewed = useRef(false);
  useEffect(() => {
    if (draft === null && reviewed.current) add.current?.focus();
    reviewed.current = draft !== null;
  }, [draft]);
  const { data, failed, reload } = useServerData<{
    ingredients: Ingredient[];
    stock: StockItem[];
  }>(
    async () => {
      const query = { location_id: place };
      const [ingredients, stock] = await Promise.all([
        api.listAll('listIngredients'),
        api.listAll('listStock', { query }),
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
  if (draft !== null) {
    return (
      <Review
        key={draft.purchase.id}
        access={access}
        draft={draft}
        onSaved={reload}
        onClose={() => {
          setDraft(null);
          // what was typed before the invoice is still there to save
          if (typing !== undefined && wasTyped(typing)) setOpen({ kind: 'add' });
        }}
      />
    );
  }
  const inFilter = (f: Filter) => (f === 'all' ? items : items.filter((i) => levelOf(i) === f));
  const list = inFilter(filter).filter((i) => matches(i.name, text));
  const close = () => {
    setOpen(null);
  };
  const chosen = open?.kind === 'item' ? items.find((i) => i.id === open.id) : undefined;
  const opens = canWrite || canSeeCosts;
  const cells = (i: Item) => (
    <>
      <span className="inv-name">
        <b>{i.name}</b> <Mark item={i} />
      </span>{' '}
      <LevelBar item={i} />
      <Qty main value={i.have} unit={i.unit} />{' '}
      <span className="sr-only">{T.insumos.colMinimo}</span> <Qty value={i.min} unit={i.unit} />{' '}
      <span className="sr-only">{T.insumos.colMaximo}</span> <Qty value={i.max} unit={i.unit} />
    </>
  );
  return (
    <>
      <header className="inv-top">
        {tabs}
        {(canOrder || canWaste || canWrite) && (
          <div className="inv-actions" role="group" aria-label={T.a11y.acciones}>
            {canReceive && (
              <button
                type="button"
                className="btn btn-outline"
                disabled={data === null}
                onClick={() => {
                  setOpen({ kind: 'order' });
                }}
              >
                <Icon name="cart" />
                {T.insumos.pedir}
              </button>
            )}
            {canOrder && (
              <button
                ref={add}
                type="button"
                className={`btn ${canReceive ? 'btn-primary' : 'btn-outline'}`}
                disabled={data === null}
                onClick={() => {
                  setOpen({ kind: 'add' });
                }}
              >
                <Icon name="goodsIn" />
                {canReceive ? T.insumos.agregar : PURCHASING_ES.titulo}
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
        <SlideTabs
          label={T.a11y.filtros}
          options={FILTERS.map((value) => ({
            value,
            label: T.insumos.filtro(T.insumos.filtros[value], inFilter(value).length),
          }))}
          value={filter}
          onChange={setFilter}
        />
      )}
      {items.length > 0 && (
        <div className="inv-list is-stock">
          <p className="inv-cols" aria-hidden="true">
            <span>{T.insumos.colNombre}</span>
            <span>{T.insumos.colExistencia}</span>
            <span>{T.insumos.colMinimo}</span>
            <span>{T.insumos.colMaximo}</span>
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
          {list.length === 0 && (
            <p className="inv-empty">
              {text === '' ? T.vacios.filtro : T.vacios.sinResultados(text)}
            </p>
          )}
        </div>
      )}
      {open?.kind === 'order' && (
        <OrderPanel
          access={access}
          place={place}
          items={items}
          onChanged={reload}
          onClose={close}
        />
      )}
      {open?.kind === 'add' && data !== null && (
        <AddPanel
          access={access}
          place={place}
          items={items}
          ingredients={data.ingredients}
          onSaved={reload}
          start={typing}
          onReview={(next, left) => {
            close();
            setDraft(next);
            setTyping(left);
          }}
          onClose={() => {
            close();
            setTyping(undefined);
          }}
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
      {data !== null && chosen !== undefined && (
        <IngredientPanel
          access={access}
          place={place}
          item={chosen}
          all={data.ingredients}
          onSaved={reload}
          onClose={close}
        />
      )}
      {data !== null && open?.kind === 'new' && (
        <NewIngredientPanel
          access={access}
          place={place}
          all={data.ingredients}
          onSaved={reload}
          onClose={close}
        />
      )}
    </>
  );
}
