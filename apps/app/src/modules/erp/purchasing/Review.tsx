import { useEffect, useMemo, useRef, useState } from 'react';
import type { Ingredient, PaymentMethod, Purchase, PurchaseLine } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { pesos } from '../costing/costing';
import { METHODS } from '../finance/expenses/expenses';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import {
  Choose,
  dateText,
  Field,
  FormSheet,
  type InventoryAccess,
  Num,
  Pick,
  sayWithUndo,
  useSave,
} from '../inventory/kit';
import { big } from '../inventory/rules';
import {
  type Answer,
  asksHolds,
  type Category,
  comesIn,
  decision,
  lineQty,
  pick,
  startAnswer,
} from './purchases';
import { PURCHASING_ES as T } from './purchasingStrings';
import { Sums } from './Sums';

const G = T.gasto;
const FEW_CATEGORIES = 3;

/** An invoice that was read and is not saved yet. */
export interface Draft {
  place: string;
  purchase: Purchase;
  warnings: readonly string[];
  lastMethod: PaymentMethod | null;
  ingredients: readonly Ingredient[];
  categories: readonly Category[];
  /** What was already answered, when the person comes back to it. */
  saved: { answers: readonly Answer[]; method: PaymentMethod | null } | null;
}

// shortcut: as in Contar, kept in memory so opening another module does not lose the answers but
// reloading the page does; the server already keeps the draft, so it can keep them too.
const unfinished = new Map<string, Draft>();
export const unfinishedAt = (place: string): Draft | null => unfinished.get(place) ?? null;

/** The invoice takes the place of the list: only what Tamal does not know is asked. */
export function Review({
  access,
  draft,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  draft: Draft;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const { purchase, categories } = draft;
  const pool = useMemo(() => new Map(draft.ingredients.map((i) => [i.id, i])), [draft]);
  const [answers, setAnswers] = useState<readonly Answer[]>(
    () => draft.saved?.answers ?? purchase.lines.map((l) => startAnswer(l, pool)),
  );
  const [method, setMethod] = useState<PaymentMethod | null>(
    () =>
      draft.saved?.method ?? METHODS.find(({ value }) => value === draft.lastMethod)?.value ?? null,
  );
  const [tried, setTried] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** The line opened with Cambiar: its button is gone, so its question takes the focus. */
  const [reopened, setReopened] = useState<string | null>(null);
  const { saving, failure, save } = useSave(onExpired);
  const page = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);

  const keep = (next: { answers?: readonly Answer[]; method?: PaymentMethod }) => {
    const saved = { answers, method, ...next };
    unfinished.set(draft.place, { ...draft, saved });
    setAnswers(saved.answers);
    setMethod(saved.method);
  };
  const set = (id: string, more: Partial<Answer>) => {
    keep({
      answers: answers.map((a, n) => (purchase.lines[n]?.id === id ? { ...a, ...more } : a)),
    });
  };
  const leave = () => {
    unfinished.delete(draft.place);
    onClose();
  };

  const nameOfCategory = (id: string | null) =>
    id === null ? null : (categories.find((c) => c.id === id)?.name ?? null);
  const rows = purchase.lines.flatMap((line, n) => {
    const a = answers[n];
    return a === undefined ? [] : [{ line, a, i: pool.get(a.id ?? '') }];
  });
  const open = rows.filter(({ a }) => !a.done);
  const ready = rows.filter(({ a }) => a.done);
  const spends = ready.some(({ a }) => a.what === 'other' && a.category !== null);
  const unpaid = spends && method === null;

  /** The next question, or the button that saves when there is none. */
  const next = () => {
    requestAnimationFrame(() => {
      const to =
        page.current?.querySelector<HTMLElement>('.buy-ask :is(input, button)') ??
        page.current?.querySelector<HTMLElement>('.buy-pay input') ??
        page.current?.querySelector<HTMLElement>('.inv-bottom button');
      to?.focus();
    });
  };
  const submit = () => {
    if (open.length > 0 || unpaid) {
      setTried(true);
      requestAnimationFrame(() => {
        page.current?.querySelector<HTMLElement>('.is-bad :is(input, button)')?.focus();
      });
      return;
    }
    save(async () => {
      const { id } = purchase;
      await api.call('confirmPurchase', {
        path: { id },
        body: {
          lines: rows.map(({ line, a, i }) => decision(line, a, i)),
          payment_method: spends ? method : null,
          location_id: draft.place,
        },
      });
      sayWithUndo(
        T.guardada,
        T.deshecha,
        () => api.call('reversePurchase', { path: { id } }),
        onSaved,
      );
      onSaved();
      leave();
    });
  };

  return (
    <div ref={page}>
      <header className="buy-head">
        <button
          type="button"
          className="buy-back"
          disabled={saving}
          onClick={() => {
            if (unfinished.has(draft.place)) setLeaving(true);
            else leave();
          }}
        >
          <Icon name="back" />
          {T.titulo}
        </button>
        <h2 ref={title} tabIndex={-1}>
          {T.factura(purchase.folio)}
        </h2>
        <p className="hint">
          {[purchase.supplier_name, dateText(purchase.document_date)].filter(Boolean).join(', ')}
        </p>
      </header>
      {/* what is being saved cannot change under it */}
      <fieldset className="buy-review" disabled={saving}>
        {draft.warnings.length > 0 && (
          <div className="inv-note buy-note">
            {draft.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        )}
        {open.length > 0 && (
          <section>
            <h3>{T.porAclarar}</h3>
            <ul className="buy-cards">
              {open.map(({ line, a, i }) => (
                <li key={line.id} className={tried ? 'is-bad' : ''}>
                  <Ask
                    line={line}
                    a={a}
                    ingredient={i}
                    draft={draft}
                    tried={tried}
                    focused={reopened === line.id}
                    onChange={(more) => {
                      set(line.id, more);
                    }}
                    onDone={(more) => {
                      set(line.id, { ...more, done: true });
                      setReopened(null);
                      next();
                    }}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}
        {ready.length > 0 && (
          <section>
            <h3>{T.listos}</h3>
            <ul className="inv-moves buy-lines">
              {ready.map(({ line, a, i }) => (
                <li key={line.id}>
                  <span>
                    <b>{a.what === 'other' ? line.description : i?.name}</b>
                    <small>
                      {a.what === 'ingredient'
                        ? enters(line, a, i)
                        : a.category === null
                          ? G.fuera
                          : G.va(
                              nameOfCategory(a.category) ?? '',
                              G.monto(pesos(line.line_total), purchase.tax > 0),
                            )}
                    </small>
                  </span>
                  <button
                    type="button"
                    className="inv-new is-text"
                    aria-label={T.a11y.cambiar(line.description)}
                    onClick={() => {
                      setReopened(line.id);
                      set(line.id, { done: false, guess: false });
                    }}
                  >
                    {T.cambiar}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {spends && (
          <div className={tried && unpaid ? 'buy-pay is-bad' : 'buy-pay'}>
            <Field label={T.pago.pregunta} error={tried && unpaid ? T.pago.error : undefined}>
              <Pick
                label={T.pago.pregunta}
                options={METHODS.map((m) => [m.value, m.label] as const)}
                value={method}
                invalid={tried && unpaid}
                onChange={(value) => {
                  keep({ method: value });
                }}
              />
            </Field>
          </div>
        )}
        <Sums
          parts={rows.map(({ line, a }) => ({
            total: line.line_total,
            category:
              a.what === 'ingredient' ? undefined : a.done ? nameOfCategory(a.category) : null,
          }))}
          tax={purchase.tax}
          total={purchase.total}
        />
      </fieldset>
      <footer className="inv-bottom">
        {failure !== null && (
          <p className="field-error" role="alert">
            {failure}
          </p>
        )}
        <p role="status">{T.faltan(open.length, unpaid)}</p>
        <button type="button" className="btn btn-primary" disabled={saving} onClick={submit}>
          {saving && <Spinner />}
          {saving ? INVENTORY_ES.shell.guardando : T.guardar}
        </button>
      </footer>
      {leaving && (
        <FormSheet
          title={INVENTORY_ES.avisos.salirTitulo}
          main={INVENTORY_ES.avisos.quedarse}
          onSubmit={() => {
            setLeaving(false);
          }}
          onClose={() => {
            setLeaving(false);
          }}
          second={
            <button type="button" className="btn btn-outline" onClick={leave}>
              {INVENTORY_ES.avisos.salir}
            </button>
          }
        >
          <p>{INVENTORY_ES.avisos.salirTexto}</p>
        </FormSheet>
      )}
    </div>
  );
}

/** "20 kg a $31.00 por kg, antes $28.00" */
function enters(line: PurchaseLine, a: Answer, i: Ingredient | undefined): string {
  const it = comesIn(line, a, i);
  if (it === null) return '';
  const now = T.entra(it.qty, it.price, it.unit);
  return it.before === null ? now : `${now}, ${T.antes(it.before)}`;
}

/** One doubtful line as a question: is it this one, which one is it, how much a box holds; and
 * when it is no ingredient, whether it is kept as an expense. */
function Ask({
  line,
  a,
  ingredient: i,
  draft,
  tried,
  focused,
  onChange,
  onDone,
}: {
  line: PurchaseLine;
  a: Answer;
  ingredient: Ingredient | undefined;
  draft: Draft;
  tried: boolean;
  focused: boolean;
  onChange: (more: Partial<Answer>) => void;
  onDone: (more: Partial<Answer>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [missed, setMissed] = useState(false);
  const control = () =>
    box.current?.querySelector<HTMLElement>('input:checked') ??
    box.current?.querySelector<HTMLElement>('input, button');
  // The question changed, so the button that was pressed is gone.
  const step = `${a.what} ${a.id ?? ''}`;
  const was = useRef(focused ? '' : step);
  useEffect(() => {
    if (was.current === step) return;
    was.current = step;
    setMissed(false);
    (
      box.current?.querySelector<HTMLElement>('input:checked') ??
      box.current?.querySelector<HTMLElement>('input, button')
    )?.focus();
  }, [step]);

  const short = missed || tried;
  const says = (
    <p className="buy-says">
      <b className="mono">{line.description}</b>
      <span>
        {T.unidad(line.qty, line.unit)}, {pesos(line.line_total)}
      </span>
    </p>
  );
  const unanswered = tried && (
    <p className="buy-fix" role="alert">
      {T.errorAclara}
    </p>
  );

  if (a.what === 'other') {
    const { categories } = draft;
    const first = categories.slice(0, FEW_CATEGORIES);
    return (
      <div className="buy-ask" ref={box}>
        {says}
        {unanswered}
        <h4>{G.pregunta}</h4>
        <Categories
          first={first}
          all={categories}
          value={a.category}
          error={missed && a.category === null ? G.error : undefined}
          onChange={(category) => {
            onChange({ category });
          }}
        />
        <div className="buy-answers">
          <button
            type="button"
            className="btn btn-outline is-yes"
            onClick={() => {
              if (a.category !== null) {
                onDone({});
                return;
              }
              setMissed(true);
              control()?.focus();
            }}
          >
            {G.si}
          </button>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              onDone({ category: null });
            }}
          >
            {G.no}
          </button>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              onChange({ what: 'ingredient' });
            }}
          >
            {G.esInsumo}
          </button>
        </div>
      </div>
    );
  }

  const not = (
    <button
      type="button"
      className="btn btn-outline"
      onClick={() => {
        // who cannot save an expense has nothing else to answer
        if (draft.categories.length === 0) onDone({ what: 'other', category: null });
        else onChange({ what: 'other', category: a.category ?? line.expense_category_id ?? null });
      }}
    >
      {T.noEs}
    </button>
  );
  if (i === undefined) {
    return (
      <div className="buy-ask" ref={box}>
        {says}
        {unanswered}
        <Choose
          waits
          label={T.queEs}
          find={T.buscarInsumo}
          choices={draft.ingredients}
          chosen={null}
          error={undefined}
          onPick={(id) => {
            onChange(pick(line, draft.ingredients.find((x) => x.id === id) ?? null));
          }}
        />
        <div className="buy-answers">{not}</div>
      </div>
    );
  }
  const empty = lineQty(line, a, i) === null;
  const yes = () => {
    if (!empty) {
      onDone({ guess: false });
      return;
    }
    setMissed(true);
    control()?.focus();
  };
  return (
    <div className="buy-ask" ref={box}>
      {says}
      {unanswered}
      <h4>{a.guess ? T.pregunta(i.name) : i.name}</h4>
      {asksHolds(line, i) && (
        <Field
          label={T.cadaUnidad(line.unit)}
          error={short && empty ? T.errorCada(line.unit) : undefined}
        >
          <span className="inv-unit is-short">
            <Num
              label={`${T.cadaUnidad(line.unit)} ${big(i.base_unit)}`}
              value={a.holds}
              invalid={short && empty}
              onValue={(holds) => {
                onChange({ holds });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') yes();
              }}
            />
            {big(i.base_unit)}
          </span>
        </Field>
      )}
      <p className="hint" role="status">
        {enters(line, a, i)}
      </p>
      <div className="buy-answers">
        <button type="button" className="btn btn-outline is-yes" onClick={yes}>
          {a.guess ? T.si(i.name) : T.listo}
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => {
            onChange(pick(line, null));
          }}
        >
          {T.otro}
        </button>
        {not}
      </div>
    </div>
  );
}

function Categories({
  first,
  all,
  value,
  error,
  onChange,
}: {
  first: readonly Category[];
  all: readonly Category[];
  value: string | null;
  error: string | undefined;
  onChange: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [every, setEvery] = useState(
    all.length <= first.length || (value !== null && !first.some((c) => c.id === value)),
  );
  return (
    <Field label={G.categoria} error={error}>
      <div className="buy-categories" ref={box}>
        <Pick
          label={G.categoria}
          options={(every ? all : first).map((c) => [c.id, c.name] as const)}
          value={value}
          invalid={error !== undefined}
          onChange={onChange}
        />
        {!every && (
          <button
            type="button"
            className="inv-new is-text"
            onClick={() => {
              setEvery(true);
              requestAnimationFrame(() => {
                box.current?.querySelectorAll('input')[first.length]?.focus();
              });
            }}
          >
            {G.mas}
          </button>
        )}
      </div>
    </Field>
  );
}
