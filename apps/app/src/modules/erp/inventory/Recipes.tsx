import { useMemo, useState } from 'react';
import type { DishCost, Ingredient, Recipe } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { useServerData } from '../../admin/kit';
import { pesos } from '../costing/costing';
import { INVENTORY_ES as T } from './inventoryStrings';
import { costText, Find, Loading, MarginText, type SectionProps } from './kit';
import { RecipeSheet } from './RecipeSheet';
import { matches, type RecipeRow, recipeRows, savedMargin } from './rules';

function Cells({ row }: { row: RecipeRow }) {
  if (row.recipe === null) {
    return (
      <span className="inv-margin">
        <span className="inv-badge">{T.recetas.sinReceta}</span>
      </span>
    );
  }
  if (row.dish === null) {
    return (
      <>
        <span className="inv-cost">{costText(row.prep)}</span>{' '}
        <span className="inv-margin">
          <small>{T.recetas.preparacion}</small>
        </span>
      </>
    );
  }
  const margin = savedMargin(row.dish);
  return margin === null || row.dish.cost == null ? (
    <span className="inv-margin">
      <span className="inv-badge">{T.recetas.faltaCosto}</span>
    </span>
  ) : (
    <>
      <span className="inv-cost">{pesos(row.dish.cost)}</span> <MarginText margin={margin} />
    </>
  );
}

/** Recetas: what each dish costs and leaves, the ones that need work first. */
export function Recipes({ access, place, tabs, picker, asked }: SectionProps) {
  const { api, onExpired, canWrite } = access;
  const [text, setText] = useState('');
  const [open, setOpen] = useState<string | null>(asked);
  const { data, failed, reload } = useServerData<{
    dishes: DishCost[];
    ingredients: Ingredient[];
    recipes: Recipe[];
  }>(
    async () => {
      const [dishes, ingredients, recipes] = await Promise.all([
        api.listAll('listDishCosts', { query: { location_id: place } }),
        // the archived ones too: a saved recipe may still carry one
        api.listAll('listIngredients', { query: { include_inactive: true } }),
        api.listAll('listRecipes'),
      ]);
      return { dishes, ingredients, recipes };
    },
    place,
    onExpired,
    T.errores.cargar,
  );
  const rows = useMemo(
    () => (data === null ? [] : recipeRows(data.dishes, data.ingredients, data.recipes)),
    [data],
  );
  const list = rows.filter((r) => matches(r.name, text));
  const chosen = rows.find((r) => r.id === open);
  return (
    <>
      <header className="inv-top">{tabs}</header>
      <div className="inv-tools">
        <Find label={T.recetas.buscar} value={text} onChange={setText} />
        {canWrite && (
          <button
            type="button"
            className="inv-new"
            aria-label={T.recetas.nueva}
            disabled={data === null}
            onClick={() => {
              setOpen('');
            }}
          >
            <Icon name="plus" />
            <span>{T.recetas.nueva}</span>
          </button>
        )}
        {picker}
      </div>
      {(data === null || failed !== null) && <Loading failed={failed} reload={reload} />}
      {data !== null && rows.length === 0 && (
        <div className="inv-empty">
          <b>{T.vacios.recetas}</b>
          <p>{T.vacios.recetasTexto}</p>
        </div>
      )}
      {rows.length > 0 && (
        <div className="inv-list">
          <p className="inv-cols" aria-hidden="true">
            <span>{T.recetas.colNombre}</span>
            <span>{T.recetas.colCosto}</span>
            <span>{T.recetas.colMargen}</span>
          </p>
          <ul aria-label={T.a11y.listaRecetas}>
            {list.map((r) => (
              <li key={r.id}>
                {canWrite ? (
                  <button
                    type="button"
                    className="inv-row is-recipe"
                    onClick={() => {
                      setOpen(r.id);
                    }}
                  >
                    <b>{r.name}</b> <Cells row={r} />
                  </button>
                ) : (
                  <div className="inv-row is-recipe">
                    <b>{r.name}</b> <Cells row={r} />
                  </div>
                )}
              </li>
            ))}
          </ul>
          {list.length === 0 && <p className="inv-empty">{T.vacios.sinResultados(text)}</p>}
        </div>
      )}
      {data !== null && open !== null && (open === '' || chosen !== undefined) && (
        <RecipeSheet
          access={access}
          place={place}
          row={chosen ?? null}
          ingredients={data.ingredients}
          recipes={data.recipes}
          onSaved={reload}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </>
  );
}
