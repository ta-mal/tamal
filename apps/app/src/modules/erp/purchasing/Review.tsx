import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type {
  Ingredient,
  PaymentMethod,
  Purchase,
  PurchaseLine,
  PurchaseSummary,
} from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { useServerData } from '../../admin/kit';
import { pesos } from '../costing/costing';
import { useBusinessDate } from '../finance/businessDay';
import { METHODS } from '../finance/expenses/expenses';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import {
  before,
  Choose,
  dateText,
  dayText,
  Field,
  FormSheet,
  type InventoryAccess,
  Loading,
  noAnswer,
  Num,
  Pick,
  refused,
  sayWithUndo,
  useSave,
} from '../inventory/kit';
import { big, qtyText } from '../inventory/rules';
import {
  type Answer,
  asksHolds,
  type Came,
  type Category,
  comesIn,
  decision,
  lineQty,
  nameOf,
  NEAR_DAYS,
  notBrought,
  pick,
  startAnswer,
  twinsOf,
  typedByHand,
} from './purchases';
import { PurchaseSheet } from './PurchaseSheet';
import { PURCHASING_ES as T } from './purchasingStrings';
import { Sums } from './Sums';

const G = T.gasto;
const M = T.mismo;
/** By the id of what was typed by hand: is it the same goods as the invoice's? */
type Same = Readonly<Record<string, boolean>>;
/** By the same id: which of its ingredients were counted since. Kept for a second try, when the
 * entry may be cancelled and no longer say it. */
type Recount = Readonly<Record<string, readonly string[]>>;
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
  saved: {
    answers: readonly Answer[];
    method: PaymentMethod | null;
    same: Same;
    recount: Recount;
    /** It was sent and had no answer: it may be saved. */
    doubt: boolean;
  } | null;
}

// shortcut: as in Contar, kept in memory so opening another module does not lose the answers but
// reloading the page does; the server already keeps the draft, so it can keep them too.
const unfinished = new Map<string, Draft>();
export const unfinishedAt = (place: string): Draft | null => unfinished.get(place) ?? null;

/** The invoice takes the place of Insumos: only what Tamal does not know is asked. */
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
  const [same, setSame] = useState<Same>(() => draft.saved?.same ?? {});
  // Read when the review opens, also when the person comes back to it: it may be cancelled by then.
  const today = useBusinessDate();
  const readNear = async () =>
    typedByHand(
      await api.listAll('listPurchases', {
        query: {
          location_id: draft.place,
          status: 'confirmed',
          start: before(purchase.document_date, NEAR_DAYS),
          end: before(purchase.document_date, -NEAR_DAYS),
        },
      }),
    );
  const near = useServerData(readNear, purchase.id, onExpired, INVENTORY_ES.errores.cargar);
  /** Somebody typed the same goods while this was open. */
  const [late, setLate] = useState(false);
  const [recount, setRecount] = useState<Recount>(() => draft.saved?.recount ?? {});
  /** The invoice had no answer: nothing can change until this very one is answered. */
  const [doubt, setDoubt] = useState(() => draft.saved?.doubt ?? false);
  const [tried, setTried] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** The purchase typed by hand that is open over the page. */
  const [seen, setSeen] = useState<PurchaseSummary | null>(null);
  /** The line opened with Cambiar: its button is gone, so its question takes the focus. */
  const [reopened, setReopened] = useState<string | null>(null);
  const { saving, failure, save } = useSave(onExpired);
  const page = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);

  const keep = (next: {
    answers?: readonly Answer[];
    method?: PaymentMethod;
    same?: Same;
    recount?: Recount;
    doubt?: boolean;
  }) => {
    const saved = { answers, method, same, recount, doubt, ...next };
    unfinished.set(draft.place, { ...draft, saved });
    setAnswers(saved.answers);
    setMethod(saved.method);
    setSame(saved.same);
    setRecount(saved.recount);
    setDoubt(saved.doubt);
  };
  const set = (id: string, more: Partial<Answer>) => {
    keep({
      answers: answers.map((a, n) => (purchase.lines[n]?.id === id ? { ...a, ...more } : a)),
    });
  };
  const leave = () => {
    unfinished.delete(draft.place);
    if (doubt) onSaved(); // it may be saved
    onClose();
  };

  const nameOfCategory = (id: string | null) =>
    id === null ? null : (categories.find((c) => c.id === id)?.name ?? null);
  const twins = twinsOf(answers, near.data ?? []);
  const rows = purchase.lines.flatMap((line, n) => {
    const a = answers[n];
    const typed = twins[n] ?? [];
    // a save in doubt goes again as it went: nothing new can be answered
    const asks = doubt
      ? undefined
      : typed.find(
          (t) =>
            same[t.purchase.id] === undefined ||
            // the same goods, and it cannot be cancelled for the invoice: saving adds them twice
            (same[t.purchase.id] === true && notBrought(answers, t.purchase).length > 0),
        );
    return a === undefined ? [] : [{ line, a, i: pool.get(a.id ?? ''), typed, asks }];
  });
  /** Of a purchase asked at another line, and answered that it came apart. */
  const apart = (id: string | null) =>
    (near.data ?? []).filter((t) => t.ingredientId === id && same[t.purchase.id] === false);
  const open = rows.filter(({ a, asks }) => !a.done || asks !== undefined);
  const ready = rows.filter(({ a, asks }) => a.done && asks === undefined);
  // Of the answers, not of the list just read: after a save whose answer was lost, what it cancelled
  // is no longer there.
  const repeated = Object.keys(same).filter((id) => same[id] === true);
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
  // read again, a question may be gone with the focus it had
  useEffect(() => {
    if (near.data !== null && document.activeElement === document.body) next();
  }, [near.data]);
  const submit = () => {
    if (near.data === null && !doubt) return;
    if (open.length > 0 || unpaid) {
      setTried(true);
      requestAnimationFrame(() => {
        page.current?.querySelector<HTMLElement>('.is-bad :is(input, button)')?.focus();
      });
      return;
    }
    setLate(false);
    save(async () => {
      const { id } = purchase;
      const counted = { ...recount };
      if (!doubt) {
        const now = await readNear();
        if (twinsOf(answers, now).some((l) => l.some((t) => same[t.purchase.id] === undefined))) {
          near.change(() => now);
          setLate(true);
          throw new Error('the same goods were typed by hand while this was open');
        }
        // What was counted since already has these goods, and the invoice adds them to it.
        for (const typedId of repeated) {
          const typed = await api.call('getPurchase', { path: { id: typedId } });
          if (typed.status === 'confirmed') counted[typedId] = typed.cancel?.stock_stays ?? [];
        }
        keep({ recount: counted });
      }
      try {
        await api.call('confirmPurchase', {
          path: { id },
          body: {
            lines: rows.map(({ line, a, i }) => decision(line, a, i)),
            payment_method: spends ? method : null,
            location_id: draft.place,
            same_goods: repeated,
          },
        });
      } catch (error) {
        if (noAnswer(error)) keep({ recount: counted, doubt: true });
        else if (refused(error)) keep({ recount: counted, doubt: false });
        throw error;
      }
      if (repeated.length > 0) toast.success(T.guardada);
      else {
        sayWithUndo(
          T.guardada,
          T.deshecha,
          () => api.call('reversePurchase', { path: { id } }),
          onSaved,
          id,
        );
      }
      const again = new Set(repeated.flatMap((typedId) => counted[typedId] ?? []));
      if (again.size > 0) {
        toast.warning(M.contar([...again]), {
          duration: Infinity,
          action: { label: M.entendido, onClick: () => undefined },
        });
      }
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
          {INVENTORY_ES.shell.insumos}
        </button>
        <h2 ref={title} tabIndex={-1}>
          {T.factura(purchase.folio)}
        </h2>
        <p className="hint">
          {[purchase.supplier_name, dateText(purchase.document_date)].filter(Boolean).join(', ')}
        </p>
      </header>
      {/* what is being saved cannot change under it */}
      <fieldset className="buy-review" disabled={saving || doubt}>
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
              {open.map(({ line, a, i, asks }) => (
                <li key={line.id} className={tried ? 'is-bad' : ''}>
                  {asks !== undefined && i !== undefined ? (
                    <Twin
                      key={asks.purchase.id}
                      line={line}
                      ingredient={i}
                      typed={asks}
                      today={today}
                      tried={tried}
                      missing={
                        same[asks.purchase.id] === true
                          ? notBrought(answers, asks.purchase).map((x) => pool.get(x)?.name)
                          : null
                      }
                      onSee={() => {
                        setSeen(asks.purchase);
                      }}
                      onAnswer={(yes) => {
                        keep({ same: { ...same, [asks.purchase.id]: yes } });
                        next();
                      }}
                    />
                  ) : (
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
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {ready.length > 0 && (
          <section>
            <h3>{T.listos}</h3>
            <ul className="inv-moves buy-lines">
              {ready.map(({ line, a, i, typed }) => (
                <li key={line.id}>
                  <span>
                    <b>{a.what === 'other' ? line.description : i?.name}</b>
                    <small>
                      {a.what === 'ingredient'
                        ? [enters(line, a, i), ...told([...typed, ...apart(a.id)], same)].join('. ')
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
                      const again = near.data?.filter((t) => t.ingredientId === a.id) ?? [];
                      const gone = new Set(again.map((t) => t.purchase.id));
                      keep({
                        answers: answers.map((x, n) =>
                          purchase.lines[n]?.id === line.id
                            ? { ...x, done: false, guess: false }
                            : x,
                        ),
                        same: Object.fromEntries(
                          Object.entries(same).filter(([id]) => !gone.has(id)),
                        ),
                      });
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
        {(failure !== null || doubt) && (
          <p className="field-error" role="alert">
            {late ? M.nueva : doubt ? INVENTORY_ES.errores.sinRespuesta : failure}
          </p>
        )}
        {near.data === null && !doubt ? (
          <Loading failed={near.failed} reload={near.reload} />
        ) : (
          <p role="status">{T.faltan(open.length, unpaid)}</p>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || (near.data === null && !doubt)}
          onClick={submit}
        >
          {saving && <Spinner />}
          {saving ? INVENTORY_ES.shell.guardando : T.guardar}
        </button>
      </footer>
      {seen !== null && (
        <PurchaseSheet
          access={access}
          id={seen.id}
          name={nameOf(seen)}
          onChanged={(was) => {
            // what was counted since keeps these goods, and the invoice adds them to it
            keep({ recount: { ...recount, [seen.id]: was.cancel?.stock_stays ?? [] } });
            onSaved();
          }}
          onClose={() => {
            near.reload(); // cancelled here, or by somebody else before
            setSeen(null);
            next();
          }}
        />
      )}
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

/** What happens to what was typed by hand. */
function told(typed: readonly Came[], same: Same): string[] {
  const says = typed.map((t) => (same[t.purchase.id] === true ? M.seCancela : M.seSuma));
  return [...new Set(says)];
}

/** The same goods were typed by hand around this date: are they these? */
function Twin({
  line,
  ingredient: i,
  typed,
  today,
  tried,
  missing,
  onSee,
  onAnswer,
}: {
  line: PurchaseLine;
  ingredient: Ingredient;
  typed: Came;
  today: string;
  tried: boolean;
  /** "Sí" was said, and these are not in the invoice (one with no name is not listed any more). */
  missing: readonly (string | undefined)[] | null;
  onSee: () => void;
  onAnswer: (yes: boolean) => void;
}) {
  const { document_date, total } = typed.purchase;
  return (
    <div className="buy-ask">
      <Says line={line} />
      {tried && missing === null && (
        <p className="buy-fix" role="alert">
          {T.errorAclara}
        </p>
      )}
      <h4>{M.pregunta}</h4>
      <p className="hint">
        {M.texto(
          dayText(document_date, today),
          qtyText(typed.qty, i.base_unit),
          i.name,
          (typed.purchase.goods?.length ?? 1) - 1,
          pesos(total),
        )}
      </p>
      {missing !== null && (
        <p className="buy-fix" role="alert">
          {M.parte(i.name, [...new Set(missing.map((name) => name ?? M.otros))])}
        </p>
      )}
      <div className="buy-answers">
        {missing === null ? (
          <button
            type="button"
            className="btn btn-outline is-yes"
            onClick={() => {
              onAnswer(true);
            }}
          >
            {M.si}
          </button>
        ) : (
          <button type="button" className="btn btn-outline is-yes" onClick={onSee}>
            {T.verCompra}
          </button>
        )}
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => {
            onAnswer(false);
          }}
        >
          {M.no}
        </button>
      </div>
    </div>
  );
}

const Says = ({ line }: { line: PurchaseLine }) => (
  <p className="buy-says">
    <b className="mono">{line.description}</b>
    <span>
      {T.unidad(line.qty, line.unit)}, {pesos(line.line_total)}
    </span>
  </p>
);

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
  const says = <Says line={line} />;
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
