import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  type BaseUnit,
  type Ingredient,
  isApiError,
  newIdempotencyKey,
  type Recipe,
  type RecipeUpsert,
} from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { noAnswer } from '../../admin/menuForm';
import { pesos } from '../costing/costing';
import { IngredientSheet } from './IngredientSheet';
import { INVENTORY_ES as T } from './inventoryStrings';
import { Field, FormSheet, type InventoryAccess, MarginText, Num, Pick, useSave } from './kit';
import {
  big,
  contains,
  finePesos,
  inBig,
  type Line,
  lineCost,
  liveMargin,
  micro,
  newLine,
  per,
  perYield,
  plain,
  readLine,
  type RecipeRow,
  recipeCost,
  savedLines,
  savedMargin,
  shownUnit,
  wire,
} from './rules';

const UNITS: readonly (readonly [BaseUnit, string])[] = [
  ['g', T.insumo.unidades.g],
  ['ml', T.insumo.unidades.ml],
];

/** What a save would send, as text: equal to what was opened means nothing to save. */
const picture = (lines: readonly Line[], makes: string) =>
  JSON.stringify([lines.map((l) => [l.ingredient.id, String(micro(l.qty)), l.unit]), makes]);

/** All that is sent of a recipe, to tell whether the one stored is one this sheet sent. */
const content = (r: Pick<Recipe | RecipeUpsert, 'status' | 'yield_qty' | 'lines'>) =>
  JSON.stringify([
    r.status,
    String(micro(r.yield_qty)),
    r.lines
      .map((l) => [
        l.ingredient_id,
        String(micro(l.qty)),
        l.unit,
        l.yield_override_pct == null ? null : String(micro(l.yield_override_pct)),
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  ]);

/** The recipe of a dish or of a preparation; with no `row`, a new preparation. */
export function RecipeSheet({
  access,
  row,
  ingredients,
  recipes,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  row: RecipeRow | null;
  ingredients: readonly Ingredient[];
  recipes: readonly Recipe[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const dish = row?.dish ?? null;
  const saved = row?.recipe ?? null;
  const [first] = useState(() => ({
    lines: savedLines(saved, new Map(ingredients.map((i) => [i.id, i]))),
    makes: row?.prep == null ? '' : inBig(saved?.yield_qty, row.prep.base_unit),
  }));
  const [lines, setLines] = useState(first.lines);
  const [makes, setMakes] = useState(first.makes);
  const [name, setName] = useState('');
  const [unit, setUnit] = useState<BaseUnit>(row?.prep?.base_unit ?? 'g');
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [creating, setCreating] = useState(false);
  /** Made from this recipe: the list behind does not have them yet. */
  const [added, setAdded] = useState<Ingredient[]>([]);
  /** The new preparation, once its ingredient exists: a retry only saves the recipe. */
  const [made, setMade] = useState<Ingredient | null>(null);
  const [key] = useState(newIdempotencyKey);
  /** The `recipe_version` what is typed goes over; 0: there was no recipe (#2231). */
  const [seen, setSeen] = useState(saved?.recipe_version ?? 0);
  /** What went out with no answer: it may be stored. */
  const [unanswered, setUnanswered] = useState<readonly string[]>([]);
  /** A save was refused: what is stored is not what was opened. */
  const [refused, setRefused] = useState(false);
  /** So what was opened, put back, is still something to save. */
  const moved = refused || unanswered.length > 0;
  const { saving, failure, save } = useSave(onExpired);
  const write = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (focusId === null) return;
    list.current?.querySelector<HTMLElement>(`[data-id="${focusId}"]`)?.focus();
    setFocusId(null);
  }, [focusId]);

  const all = useMemo(() => [...ingredients, ...added], [ingredients, added]);
  const pool = useMemo(() => {
    const of = new Map(recipes.map((r) => [r.target_id, r]));
    return all.filter(
      (i) => i.is_active !== false && (row === null || !contains(of, i.id, row.id)),
    );
  }, [all, recipes, row]);
  const read = readLine(text, pool);

  const add = (ingredient: Ingredient) => {
    if (lines.some((l) => l.ingredient.id === ingredient.id)) {
      setWrong(T.errores.ingredienteRepetido(ingredient.name));
      return;
    }
    const line = newLine(ingredient, read.qty, read.unit);
    setLines([...lines, line]);
    setText('');
    setWrong(null);
    // no quantity yet: ask for it in its own line
    if (line.qty === '') setFocusId(ingredient.id);
    else write.current?.focus();
  };

  const changed = picture(lines, makes) !== picture(first.lines, first.makes);
  const cleanName = name.trim();
  const twin =
    row === null
      ? all.find(
          (i) => i.id !== made?.id && i.is_active !== false && plain(i.name) === plain(cleanName),
        )
      : undefined;
  const yieldQty =
    dish === null ? (micro(makes) ?? 0n) * per(unit) : (micro(saved?.yield_qty) ?? 1_000_000n);
  const empty = (l: Line) => (micro(l.qty) ?? 0n) === 0n;
  const bad = {
    name:
      row !== null
        ? undefined
        : cleanName === ''
          ? T.errores.nombre
          : twin === undefined
            ? undefined
            : T.errores.nombreRepetido(twin.name),
    lines: lines.length === 0 ? T.errores.recetaVacia : undefined,
    makes: yieldQty === 0n ? T.errores.rinde : undefined,
  };
  const error: Partial<typeof bad> = tried ? bad : {};

  /** Saves over the version seen. A conflict is thrown, unless what is stored is this sheet's own
   * save, whose answer never came: then it goes over that one. */
  const store = async (body: RecipeUpsert) => {
    const send = async (version: number) => {
      try {
        await api.call('upsertRecipe', { body: { ...body, recipe_version: version } });
      } catch (error) {
        if (noAnswer(error)) setUnanswered((sent) => [...sent, content(body)]);
        throw error;
      }
    };
    try {
      await send(seen);
    } catch (error) {
      if (!isApiError(error) || error.code !== 'version_conflict') throw error;
      setRefused(true);
      const all = await api
        .listAll('listRecipes', {
          query: { target_kind: body.target_kind, target_id: body.target_id },
        })
        .catch(() => {
          throw error; // the conflict is still what happened
        });
      const now = all.find((r) => r.target_id === body.target_id);
      // what was typed stays, and the next save goes over this one
      setSeen(now?.recipe_version ?? 0);
      if (now === undefined || !unanswered.includes(content(now))) throw error;
      await send(now.recipe_version); // nobody to blame
    }
  };

  const submit = () => {
    setTried(true);
    if (text.trim() !== '') {
      setWrong(T.errores.insumo);
      return;
    }
    if (saved !== null && !changed && !moved) {
      onClose();
      return;
    }
    if (
      bad.name !== undefined ||
      bad.lines !== undefined ||
      bad.makes !== undefined ||
      lines.some(empty)
    ) {
      return;
    }
    save(async () => {
      let target = row?.id ?? made?.id;
      if (target === undefined) {
        const ingredient = await api.call('createIngredient', {
          body: { name: cleanName, base_unit: unit },
          idempotencyKey: key,
        });
        setMade(ingredient);
        target = ingredient.id;
      } else if (made !== null && made.name !== cleanName) {
        setMade(
          await api.call('updateIngredient', {
            path: { id: made.id },
            body: { name: cleanName, version: made.version },
          }),
        );
      }
      // A key of its own on each try (the client's): the same recipe twice is the same recipe,
      // and a retry may carry what was corrected meanwhile.
      await store({
        target_kind: dish === null ? 'ingredient' : 'menu_item',
        target_id: target,
        yield_qty: wire(yieldQty),
        status: 'confirmed',
        lines: lines.map((l) => ({
          ingredient_id: l.ingredient.id,
          qty: wire(micro(l.qty) ?? 0n),
          unit: l.unit,
          yield_override_pct: l.yieldPct,
        })),
      });
      toast.success(T.avisos.recetaGuardada(row?.name ?? cleanName));
      onSaved();
      onClose();
    });
  };

  const { cost, missing } = recipeCost(lines);
  const each = dish === null ? cost : (perYield(cost, yieldQty) ?? cost);
  // Until something changes, a dish shows what the server says it costs.
  const same = !changed && dish?.cost != null ? dish : null;
  const margin = dish === null ? null : same === null ? liveMargin(dish, each) : savedMargin(same);
  const perUnit = perYield(cost * per(unit), yieldQty);
  const lineError = wrong ?? error.lines;
  return (
    <>
      <FormSheet
        title={row?.name ?? T.receta.tituloNueva}
        main={T.receta.guardar}
        dirty={changed || text !== '' || name !== '' || moved}
        saving={saving}
        failure={failure}
        onSubmit={submit}
        onClose={() => {
          onClose();
          if (made !== null) {
            // its recipe was never saved: without it, it would stay as something that is bought
            void api
              .call('archiveIngredient', { path: { id: made.id } })
              .catch(() => undefined)
              .then(onSaved);
            // the list behind does not have them yet, or a recipe that may be stored
          } else if (added.length > 0 || moved) onSaved();
        }}
      >
        {row === null && (
          <>
            <Field label={T.receta.nombre} error={error.name}>
              <input
                data-first=""
                className="inv-text"
                aria-label={T.receta.nombre}
                aria-invalid={error.name !== undefined}
                placeholder={T.receta.nombreEjemplo}
                maxLength={120}
                autoComplete="off"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </Field>
            {made === null && (
              <Field label={T.insumo.unidad}>
                <Pick label={T.insumo.unidad} options={UNITS} value={unit} onChange={setUnit} />
              </Field>
            )}
          </>
        )}
        <section className="inv-section">
          <h3>{T.receta.ingredientes}</h3>
          <p className="hint">{T.receta.cantidadAyuda}</p>
          <ul className="inv-lines" ref={list} aria-label={T.a11y.listaIngredientes}>
            {lines.map((l) => {
              const { id, name: what } = l.ingredient;
              const price = lineCost(l);
              const miss = tried && empty(l);
              return (
                <li key={id}>
                  <b>{what}</b>
                  <span className="inv-unit">
                    <Num
                      data-id={id}
                      label={T.a11y.cantidadIngrediente(what, shownUnit(l.unit))}
                      value={l.qty}
                      onValue={(qty) => {
                        setLines(lines.map((x) => (x === l ? { ...l, qty } : x)));
                      }}
                      invalid={miss}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        e.preventDefault();
                        write.current?.focus();
                      }}
                    />
                    <i>{shownUnit(l.unit)}</i>
                  </span>
                  <span className="mono">
                    {price === null ? T.insumos.sinCosto : finePesos(price)}
                  </span>
                  <button
                    type="button"
                    className="inv-x"
                    aria-label={T.a11y.quitarIngrediente(what)}
                    onClick={() => {
                      setLines(lines.filter((x) => x !== l));
                      write.current?.focus();
                    }}
                  >
                    <Icon name="close" />
                  </button>
                  {miss && (
                    <p className="field-error" role="alert">
                      {T.errores.cantidad}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="inv-write">
            <Icon name="plus" />
            <input
              ref={write}
              {...(row === null ? {} : { 'data-first': '' })}
              aria-label={T.receta.agregar}
              aria-invalid={lineError !== undefined}
              placeholder={T.receta.agregarEjemplo}
              autoComplete="off"
              autoCapitalize="none"
              enterKeyHint="done"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setWrong(null);
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (read.exact !== null) add(read.exact);
                else if (text.trim() !== '') setWrong(T.errores.insumo);
              }}
            />
          </div>
          {lineError !== undefined && (
            <p className="field-error" role="alert">
              {lineError}
            </p>
          )}
          <span className="sr-only" role="status">
            {read.name === '' ? '' : T.a11y.resultados(read.options.length)}
          </span>
          {read.name !== '' && (
            <ul className="inv-options">
              {read.options.slice(0, 5).map((i) => {
                const price = lineCost(newLine(i, read.qty, read.unit));
                return (
                  <li key={i.id}>
                    <button
                      type="button"
                      onClick={() => {
                        add(i);
                      }}
                    >
                      {i.name}
                      {read.qty !== null && price !== null && (
                        <span className="mono">{finePesos(price)}</span>
                      )}
                    </button>
                  </li>
                );
              })}
              {read.options.length === 0 && (
                <li>
                  <button
                    type="button"
                    className="inv-create"
                    onClick={() => {
                      setCreating(true);
                    }}
                  >
                    {T.receta.crear(read.name)}
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>
        {dish === null && (
          <Field label={T.receta.rinde} hint={T.receta.rindeAyuda} error={error.makes}>
            <span className="inv-unit is-short">
              <Num
                label={`${T.receta.rinde} ${big(unit)}`}
                value={makes}
                onValue={setMakes}
                invalid={error.makes !== undefined}
              />
              {big(unit)}
            </span>
          </Field>
        )}
        <dl className="inv-sum">
          {dish !== null && (
            <div>
              <dt>{T.receta.precio}</dt>
              <dd className="mono">{pesos(dish.price_net)}</dd>
            </div>
          )}
          <div>
            <dt>{T.receta.costoTotal}</dt>
            <dd className="mono">{same?.cost == null ? finePesos(each) : pesos(same.cost)}</dd>
          </div>
          {missing === 0 && lines.length > 0 && margin !== null && (
            <div className="is-big">
              <dt>{T.receta.margen}</dt>
              <dd>
                <MarginText margin={margin} />
              </dd>
            </div>
          )}
          {missing === 0 && dish === null && perUnit !== null && (
            <div className="is-big">
              <dt>{T.receta.costoPor(big(unit))}</dt>
              <dd className="mono">{finePesos(perUnit)}</dd>
            </div>
          )}
        </dl>
        {missing > 0 && <p className="inv-note">{T.receta.faltanCostos(missing)}</p>}
        {dish === null && <p className="hint">{T.receta.preparacionAyuda}</p>}
      </FormSheet>
      {creating && (
        <IngredientSheet
          access={access}
          start={{
            name: read.name.charAt(0).toUpperCase() + read.name.slice(1),
            unit:
              read.unit === 'L' || read.unit === 'ml' ? 'ml' : read.unit === 'pza' ? 'pza' : 'g',
          }}
          all={all}
          onSaved={(ingredient) => {
            setAdded((list) => [...list, ingredient]);
            add(ingredient);
          }}
          onClose={() => {
            setCreating(false);
          }}
        />
      )}
    </>
  );
}
