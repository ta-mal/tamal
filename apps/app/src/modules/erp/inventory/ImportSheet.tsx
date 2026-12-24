import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  type ImportCheck,
  type ImportExisting,
  type ImportProblem,
  type Ingredient,
  isApiError,
  type MenuItem,
  newIdempotencyKey,
} from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { useServerData } from '../../admin/kit';
import {
  byRow,
  draftOf,
  type Field,
  fresh,
  keyOf,
  marked,
  type Row,
  typedNumber,
} from './importRows';
import { INVENTORY_ES as T } from './inventoryStrings';
import {
  type Choice,
  Choose,
  FormSheet,
  type InventoryAccess,
  Loading,
  Num,
  Pick,
  sayWithUndo,
  useSave,
} from './kit';
import { bigCost, plain, shownUnit } from './rules';

const I = T.importar;
const UNITS = {
  ingredients: [...(['kg', 'l', 'pza'] as const)],
  recipes: [...(['kg', 'g', 'l', 'ml', 'pza'] as const)],
};
/** A long spreadsheet takes its time to go up, and to be saved. */
const SLOW_MS = 60_000;
const FILE_NAME = 'plantilla-insumos.xlsx';
const NONE: readonly ImportProblem[] = [];

const said = (error: unknown, offline: string) =>
  isApiError(error) && !error.unreachable ? error.messageEs : offline;

/** Importar: the template, the file, and only its rows with something to decide. */
export function ImportSheet({
  access,
  place,
  ingredients,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  ingredients: readonly Ingredient[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const [read, setRead] = useState<ImportCheck | null>(null);
  const [busy, setBusy] = useState<'template' | 'file' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const run = async (what: 'template' | 'file', work: () => Promise<void>) => {
    setBusy(what);
    setFailure(null);
    try {
      await work();
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else setFailure(said(error, T.errores.cargar));
    }
    setBusy(null);
  };
  const download = () =>
    run('template', async () => {
      const url = URL.createObjectURL(await api.call('getImportTemplate'));
      const link = document.createElement('a');
      link.href = url;
      link.download = FILE_NAME;
      link.click();
      // the browser reads it after the click
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, SLOW_MS);
    });
  const load = (file: File) =>
    run('file', async () => {
      const check = await api.call('readImport', { body: { file }, timeoutMs: SLOW_MS });
      if (fresh(check).length === 0) setFailure(I.vacio);
      else setRead(check);
    });

  if (read !== null) {
    return (
      <Review
        access={access}
        place={place}
        ingredients={ingredients}
        read={read}
        onSaved={onSaved}
        onClose={onClose}
      />
    );
  }
  return (
    <FormSheet title={I.titulo} failure={failure} onClose={onClose}>
      <ol className="inv-steps">
        <li>
          <b>{I.paso1}</b>
          <p className="hint">{I.paso1Texto}</p>
          <button
            type="button"
            className="btn btn-outline"
            disabled={busy !== null}
            onClick={() => void download()}
          >
            {busy === 'template' ? <Spinner /> : <Icon name="download" />}
            {I.descargar}
          </button>
        </li>
        <li>
          <b>{I.paso2}</b>
          <p className="hint">{I.paso2Texto}</p>
          <input
            ref={input}
            type="file"
            accept=".xlsx"
            hidden
            data-testid="import-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file !== undefined) void load(file);
              e.target.value = ''; // the same file can be chosen again
            }}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null}
            onClick={() => input.current?.click()}
          >
            {busy === 'file' ? <Spinner /> : <Icon name="upload" />}
            {busy === 'file' ? T.shell.cargando : I.elegir}
          </button>
        </li>
      </ol>
    </FormSheet>
  );
}

/** The rows with something to decide. The server says what is wrong, each time one changes. */
function Review({
  access,
  place,
  ingredients,
  read,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  ingredients: readonly Ingredient[];
  read: ImportCheck;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const [check, setCheck] = useState(read);
  const [rows, setRows] = useState(() => marked(fresh(read), read));
  const [tried, setTried] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [offline, setOffline] = useState<string | null>(null);
  const { saving, failure, save } = useSave(onExpired);
  const state = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    state.current?.focus(); // the button that was pressed is gone
  }, []);

  /** The rows as they are now, for what runs after a wait. `edit` counts the changes and `asked`
   * is the last one sent to check: an older answer is dropped, and none touches what was typed. */
  const now = useRef({
    rows,
    edit: 0,
    asked: 0,
    answer: Promise.resolve<ImportCheck | null>(read),
  });
  const put = useCallback((next: Row[]) => {
    now.current.rows = next;
    setRows(next);
  }, []);
  const review = useCallback((): Promise<ImportCheck | null> => {
    const it = now.current;
    if (it.asked === it.edit) return it.answer;
    const mine = it.edit;
    it.asked = mine;
    it.answer = (async () => {
      try {
        const next = await api.call('checkImport', { body: draftOf(it.rows) });
        if (it.asked !== mine) return await it.answer;
        setCheck(next);
        setOffline(null);
        put(marked(it.rows, next));
        return next;
      } catch (error) {
        if (it.asked !== mine) return await it.answer;
        it.asked = -1; // the next change, or Guardar, asks again
        if (isApiError(error) && error.status === 401) onExpired();
        else setOffline(said(error, T.errores.revisar));
        return null;
      }
    })();
    return it.answer;
  }, [api, onExpired, put]);
  const change = useCallback(
    (row: Row, more: Partial<Row['data']> | { out: boolean }) => {
      const it = now.current;
      it.edit += 1;
      put(
        it.rows.map((r) => {
          if (r.sheet !== row.sheet || r.data.row !== row.data.row) return r;
          return 'out' in more ? { ...r, ...more } : { ...r, data: { ...r.data, ...more } };
        }),
      );
    },
    [put],
  );

  const wrong = useMemo(() => byRow(check), [check]);
  const have = useMemo(() => new Map(check.existing.map((e) => [e.row, e])), [check]);
  const problemsOf = (r: Row) => (r.out ? NONE : (wrong.get(keyOf(r.sheet, r.data.row)) ?? NONE));
  const haveOf = (r: Row) => (r.sheet === 'ingredients' ? have.get(r.data.row) : undefined);
  const kept = rows.filter((r) => !r.out);
  const bad = kept.filter((r) => problemsOf(r).length > 0).length;
  const changed = check.new_ingredients + check.changed_ingredients;
  const replaced = check.replaced_recipes ?? [];
  const nothing = bad === 0 && changed + check.recipes === 0;

  const needsDishes = rows.some((r) => r.fields.includes('dish'));
  const menu = useServerData<MenuItem[]>(
    () =>
      needsDishes
        ? api.listAll('listMenuItems', { query: { location_id: place } })
        : Promise.resolve([]),
    needsDishes,
    onExpired,
    T.errores.cargar,
  );
  const dishes = useMemo(
    () => (menu.data === null ? null : choicesOf(menu.data.map((d) => d.name))),
    [menu.data],
  );
  // what there is, and what the file itself brings
  const names = JSON.stringify(
    kept.flatMap((r) => (r.sheet === 'ingredients' && r.data.name ? [r.data.name.trim()] : [])),
  );
  const options = useMemo(() => {
    return choicesOf([...ingredients.map((i) => i.name), ...(JSON.parse(names) as string[])]);
  }, [ingredients, names]);

  const sent = useRef({ body: '', key: '' });
  const submit = async () => {
    setTried(true);
    setWaiting(true);
    const latest = await review();
    setWaiting(false);
    if (latest === null) return;
    if (latest.problems.length > 0) {
      requestAnimationFrame(() => {
        const first = list.current?.querySelector('.is-bad');
        const fix = first?.querySelector<HTMLElement>('.inv-fix :is(input, button)');
        (fix ?? first?.querySelector('button'))?.focus();
      });
      return;
    }
    const body = { location_id: place, draft: draftOf(now.current.rows) };
    // The same rows again are the same import; other rows are another one (a key takes one body).
    const text = JSON.stringify(body);
    if (sent.current.body !== text) sent.current = { body: text, key: newIdempotencyKey() };
    save(async () => {
      const made = await api
        .call('createImport', { body, idempotencyKey: sent.current.key, timeoutMs: SLOW_MS })
        .catch((error: unknown) => {
          if (isApiError(error) && error.status === 422) {
            now.current.asked = -1; // something changed meanwhile: show which rows
            void review();
          }
          throw error;
        });
      sayWithUndo(
        I.guardado(made.new_ingredients + made.changed_ingredients, made.recipes),
        I.deshecho,
        () => api.call('undoImport', { path: { id: made.id } }),
        onSaved,
      );
      onSaved();
      onClose();
    });
  };

  return (
    <FormSheet
      title={I.titulo}
      {...(nothing ? {} : { main: bad > 0 ? I.guardar(0, 0) : I.guardar(changed, check.recipes) })}
      dirty
      saving={saving || waiting}
      failure={failure ?? offline}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <div
        ref={state}
        tabIndex={-1}
        className={bad > 0 ? 'inv-state' : 'inv-state is-ok'}
        role="status"
      >
        <Icon name={bad > 0 ? 'alert' : 'check'} />
        <p>
          <b>{nothing ? I.sinCambios : I.porCorregir(bad)}</b>
          {!nothing && `${I.listas(kept.length - bad)} ${I.nadaGuardado}`}
        </p>
      </div>
      {replaced.length > 3 ? (
        <details className="inv-replaced">
          <summary>{I.seCambian(replaced)}</summary>
          <ul>
            {replaced.map((dish, n) => (
              <li key={n}>{dish}</li>
            ))}
          </ul>
        </details>
      ) : (
        replaced.length > 0 && <p className="inv-replaced">{I.seCambian(replaced)}</p>
      )}
      <ul ref={list} className="inv-fixes" aria-label={T.a11y.listaFilas}>
        {rows
          .filter((r) => r.fields.length > 0 || haveOf(r) !== undefined)
          .map((r) => (
            <Fix
              key={keyOf(r.sheet, r.data.row)}
              row={r}
              problems={problemsOf(r)}
              existing={haveOf(r)}
              tried={tried}
              dishes={dishes}
              menuFailed={menu.failed}
              reloadMenu={menu.reload}
              options={options}
              change={change}
              review={review}
            />
          ))}
      </ul>
    </FormSheet>
  );
}

/** One choice for each name: two with the same one are told apart nowhere here. */
const choicesOf = (names: string[]): Choice[] => [
  ...new Map(names.map((name) => [plain(name), { id: name, name }])).values(),
];

/** One row: what is wrong and how to correct it, or which cost to keep. Memoized, so writing in
 * one does not draw a thousand. */
const Fix = memo(function Fix({
  row,
  problems,
  existing,
  tried,
  dishes,
  menuFailed,
  reloadMenu,
  options,
  change,
  review,
}: {
  row: Row;
  problems: readonly ImportProblem[];
  existing: ImportExisting | undefined;
  tried: boolean;
  /** Null while the menu loads. */
  dishes: readonly Choice[] | null;
  menuFailed: string | null;
  reloadMenu: () => void;
  options: readonly Choice[];
  change: (row: Row, more: Partial<Row['data']> | { out: boolean }) => void;
  review: () => Promise<unknown>;
}) {
  const { sheet, data, out, fields } = row;
  const id = useId();
  const item = useRef<HTMLLIElement>(null);
  const recipe = sheet === 'recipes';
  const where = recipe ? I.filaReceta(data.row) : I.fila(data.row);
  const name = (recipe ? data.dish : data.name)?.trim() ?? '';
  const ok = problems.length === 0;
  const isBad = (field: Field) => problems.some((p) => p.field === field);
  const label = (field: Field) => T.a11y.celda(I.campos[field], where);
  const unit = isBad('unit') ? '' : shownUnit(data.unit ?? '');

  /** A choice: checked at once. What is typed is checked on leaving its field. */
  const choose = (more: Parameters<typeof change>[1], focus?: string) => {
    change(row, more);
    void review();
    if (focus === undefined) return;
    // what was pressed gives way to something else
    requestAnimationFrame(() => {
      item.current?.querySelector<HTMLElement>(focus)?.focus();
    });
  };
  const leave = () => {
    choose({ out: !out }, '.inv-fix-head button');
  };
  const number = (field: 'cost' | 'min_qty' | 'yield_pct' | 'qty') => (
    <Num
      label={label(field)}
      aria-describedby={id}
      value={typedNumber(data[field] ?? '')}
      invalid={isBad(field)}
      onValue={(text) => {
        change(row, { [field]: text });
      }}
      onBlur={() => {
        // a word where a number goes shows as empty: left like that, it is empty
        if (data[field] && typedNumber(data[field]) === '') change(row, { [field]: '' });
        void review();
      }}
    />
  );
  const pickName = (field: 'dish' | 'ingredient', find: string, from: readonly Choice[]) => (
    <div className={`inv-fix-${field}`}>
      <Choose
        label={I.campos[field]}
        find={find}
        choices={from}
        chosen={from.find((c) => c.name === data[field]) ?? null}
        onPick={(picked) => {
          choose({ [field]: picked ?? '' }, `.inv-fix-${field} :is(.inv-chosen, input)`);
        }}
        error={undefined}
      />
    </div>
  );

  return (
    <li ref={item} className={ok ? undefined : 'is-bad'}>
      <div className="inv-fix-head">
        <p>
          <small>{where}</small>
          <b>{name === '' ? I.sinNombre : name}</b>
          {recipe && <small>{data.ingredient}</small>}
        </p>
        {!out && ok && fields.length > 0 && (
          <span className="inv-badge">
            <Icon name="check" />
            {I.corregida}
          </span>
        )}
        {fields.length > 0 && (
          <button
            type="button"
            className={out ? 'inv-new is-text' : 'inv-x'}
            {...(out ? {} : { 'aria-label': T.a11y.quitarFila(where) })}
            onClick={leave}
          >
            <Icon name={out ? 'undo' : 'close'} />
            {out && <span>{I.regresar}</span>}
          </button>
        )}
      </div>
      {out ? (
        <p className="hint">{I.quitada}</p>
      ) : (
        <div className="inv-fix" role="group" aria-label={where}>
          {!ok && (
            <div id={id}>
              {problems.map((p) => (
                <p
                  key={`${p.field}-${p.code}`}
                  className="field-error"
                  role={tried ? 'alert' : undefined}
                >
                  {p.message_es}
                </p>
              ))}
            </div>
          )}
          {fields.includes('name') && (
            <input
              className="inv-text"
              aria-label={label('name')}
              aria-describedby={id}
              aria-invalid={isBad('name')}
              placeholder={T.insumo.nombreEjemplo}
              maxLength={120}
              autoComplete="off"
              value={data.name}
              onChange={(e) => {
                change(row, { name: e.target.value });
              }}
              onBlur={() => void review()}
            />
          )}
          {fields.includes('dish') &&
            (dishes === null ? (
              <Loading failed={menuFailed} reload={reloadMenu} />
            ) : (
              pickName('dish', I.buscarPlatillo, dishes)
            ))}
          {fields.includes('ingredient') && pickName('ingredient', T.insumos.buscar, options)}
          {fields.includes('qty') && (
            <span className="inv-unit is-short">
              {number('qty')}
              {unit}
            </span>
          )}
          {fields.includes('unit') && (
            <Pick
              label={label('unit')}
              options={UNITS[sheet].map((u) => [u, shownUnit(u)] as const)}
              value={UNITS[sheet].find((u) => u === data.unit) ?? null}
              invalid={isBad('unit')}
              onChange={(next) => {
                choose({ unit: next });
              }}
            />
          )}
          {fields.includes('cost') && (
            <span className="inv-unit is-short">
              ${number('cost')}
              {unit !== '' && I.por(unit)}
            </span>
          )}
          {fields.includes('min_qty') && (
            <span className="inv-unit is-short">
              <small>{I.campos.min_qty}</small>
              {number('min_qty')}
              {unit}
            </span>
          )}
          {fields.includes('yield_pct') && (
            <span className="inv-unit is-short">
              <small>{I.campos.yield_pct}</small>
              {number('yield_pct')}%
            </span>
          )}
          {problems.some((p) => p.code === 'repeated') && (
            <button type="button" className="btn btn-outline" onClick={leave}>
              {I.quitar}
            </button>
          )}
          {ok && existing !== undefined && (
            <>
              <p className="hint">{I.yaExiste}</p>
              <Pick
                label={label('cost')}
                options={[
                  [
                    'mine',
                    existing.current_cost == null
                      ? I.dejarIgual
                      : I.dejar(bigCost(existing.current_cost, existing.base_unit)),
                  ],
                  ['file', I.cambiar(bigCost(existing.file_cost ?? '', existing.base_unit))],
                ]}
                value={data.use_file_cost === true ? 'file' : 'mine'}
                onChange={(next) => {
                  choose({ use_file_cost: next === 'file' });
                }}
              />
            </>
          )}
        </div>
      )}
    </li>
  );
});
