import { type ReactNode, useId, useState } from 'react';
import type { CountSummary, Ingredient, StockItem, Variance } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { useServerData } from '../../admin/kit';
import { pesos } from '../costing/costing';
import { useBusinessDate } from '../finance/businessDay';
import { NEW_COUNT } from './ask';
import { Count } from './Count';
import { hasDraft } from './countDraft';
import { IngredientPanel } from './IngredientPanel';
import { INVENTORY_ES as T } from './inventoryStrings';
import { type InventoryAccess, Loading, type SectionProps } from './kit';
import {
  countFindings,
  countNames,
  haveText,
  type Item,
  micro,
  qtyText,
  stockItems,
} from './rules';

const K = T.conteos;

/** Conteos (#208): what was missing in the last count; another date is one choice away. */
export function Counts({ access, place, tabs, picker, asked }: SectionProps) {
  const { api, onExpired } = access;
  const today = useBusinessDate();
  const when = useId();
  const [chosen, setChosen] = useState<string | null>(asked);
  const [open, setOpen] = useState<string | null>(null);
  const [counting, setCounting] = useState(
    () => asked === NEW_COUNT || (asked === null && hasDraft(place)),
  );
  const { data, failed, reload } = useServerData<{
    ingredients: Ingredient[];
    stock: StockItem[];
    counts: CountSummary[];
  }>(
    async () => {
      const query = { location_id: place };
      const [ingredients, stock, counts] = await Promise.all([
        api.listAll('listIngredients'),
        api.listAll('listStock', { query }),
        api.listAll('listCounts', { query: { ...query, status: 'closed' } }),
      ]);
      return { ingredients, stock, counts };
    },
    place,
    onExpired,
    T.errores.cargar,
  );
  const items = data === null ? [] : stockItems(data.ingredients, data.stock, place);
  if (counting && data !== null && (items.length > 0 || asked !== NEW_COUNT)) {
    return (
      <Count
        access={access}
        place={place}
        items={items}
        ingredients={data.ingredients}
        onSaved={() => {
          setChosen(null);
          reload();
        }}
        onClose={() => {
          setCounting(false);
        }}
      />
    );
  }
  const counts = data?.counts ?? [];
  const names = countNames(
    counts.map((c) => c.closed_at ?? c.started_at),
    today,
  );
  const shown = counts.find((c) => c.id === chosen) ?? counts[0];
  const item = items.find((i) => i.id === open);
  /** A count made in the panel is a newer one: the page stays on this. */
  const openHere = (count: string) => (ingredient: string) => {
    setChosen(count);
    setOpen(ingredient);
  };
  return (
    <>
      <header className="inv-top">
        {tabs}
        <div className="inv-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={items.length === 0}
            onClick={() => {
              setCounting(true);
            }}
          >
            <Icon name="count" />
            {T.insumos.contar}
          </button>
        </div>
      </header>
      {shown === undefined && access.locations.length > 1 && (
        <div className="inv-tools">{picker}</div>
      )}
      {(data === null || failed !== null) && <Loading failed={failed} reload={reload} />}
      {data !== null && shown === undefined && (
        <div className="inv-calm">
          <Icon name="count" />
          <h2>{K.vacio}</h2>
          <p>{K.vacioTexto}</p>
        </div>
      )}
      {shown !== undefined && (
        <Found access={access} id={shown.id} items={items} onOpen={openHere(shown.id)}>
          {picker}
          <div className="field inv-when">
            <label htmlFor={when}>{K.ver}</label>
            <select
              id={when}
              value={shown.id}
              onChange={(e) => {
                setChosen(e.target.value);
              }}
            >
              {counts.map((c, n) => (
                <option key={c.id} value={c.id}>
                  {names[n]}
                </option>
              ))}
            </select>
          </div>
        </Found>
      )}
      {data !== null && item !== undefined && (
        <IngredientPanel
          access={access}
          place={place}
          item={item}
          all={data.ingredients}
          onSaved={reload}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </>
  );
}

/** One count: the money that was missing, then each ingredient. `children` chooses the branch and
 * the count; it stays in place (and keeps the keyboard) while another one loads. */
function Found({
  access,
  id,
  items,
  onOpen,
  children,
}: {
  access: InventoryAccess;
  id: string;
  items: readonly Item[];
  onOpen: (ingredient: string) => void;
  children: ReactNode;
}) {
  const { data, failed, reload } = useServerData<Variance>(
    () => access.api.call('getCountVariance', { path: { id } }),
    id,
    access.onExpired,
    T.errores.cargar,
  );
  const found = data?.count_id === id ? countFindings(data.lines) : null;
  const rows = (list: NonNullable<typeof found>['over'], big: boolean) =>
    list.map(({ line, diff }) => {
      const unit = line.base_unit;
      const text = (qty: string) => haveText(micro(qty) ?? 0n, unit);
      const size = qtyText(diff < 0n ? -diff : diff, unit);
      const item = items.find((i) => i.id === line.ingredient_id);
      const value = line.difference_value;
      const cells = (
        <>
          <span>
            <b>{item?.name ?? line.name}</b>
            <small>{K.detalle(text(line.expected_qty), text(line.counted_qty))}</small>
          </span>
          <span className="inv-much">
            {value == null ? (
              T.insumos.sinCosto
            ) : (
              <b className={`mono${big && diff < 0n ? ' inv-lost' : ''}`}>
                {pesos(Math.abs(value))}
              </b>
            )}
            {/* from below zero, the difference would tell the figure that is not shown */}
            {(micro(line.expected_qty) ?? 0n) >= 0n && (
              <small>{diff < 0n ? T.contar.deMenos(size) : T.contar.deMas(size)}</small>
            )}
          </span>
        </>
      );
      return (
        <li key={line.ingredient_id}>
          {item === undefined ? (
            <div className="inv-row is-diff">{cells}</div>
          ) : (
            <button
              type="button"
              className="inv-row is-diff"
              onClick={() => {
                onOpen(item.id);
              }}
            >
              {cells}
            </button>
          )}
        </li>
      );
    });
  const most = Math.max(...(found?.small.map((x) => Number(x.line.tolerance_pct)) ?? []));
  return (
    <>
      <div className="inv-tools is-counts">
        {found !== null && (
          <p className="inv-total" role="status">
            <span>{K.falto}</span>{' '}
            <b className={`mono${found.missing > 0 ? ' inv-lost' : ''}`}>{pesos(found.missing)}</b>
          </p>
        )}
        {children}
      </div>
      {(found === null || failed !== null) && <Loading failed={failed} reload={reload} />}
      {found !== null && (
        <div className="inv-list" key={id}>
          {found.over.length > 0 ? (
            <ul aria-label={T.a11y.listaFaltantes}>{rows(found.over, true)}</ul>
          ) : (
            <p className="inv-empty">{K.nada}</p>
          )}
          {found.small.length > 0 && (
            <details className="inv-more">
              <summary>{K.chicas(found.small.length)}</summary>
              <p>{K.chicasAyuda(String(most))}</p>
              <ul aria-label={K.chicas(found.small.length)}>{rows(found.small, false)}</ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}
