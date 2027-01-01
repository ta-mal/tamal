import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type {
  Ingredient,
  PaymentMethod,
  Purchase,
  PurchaseLine,
  PurchaseOrder,
} from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { useServerData } from '../../admin/kit';
import { pesos } from '../costing/costing';
import { businessDay, useBusinessDate } from '../finance/businessDay';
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
import { big, hourText, micro, qtyText } from '../inventory/rules';
import {
  type Answer,
  asksHolds,
  type Came,
  type Category,
  comesIn,
  decision,
  lineQty,
  linesSeen,
  NEAR_DAYS,
  notBrought,
  offered,
  ofSupplier,
  orderOf,
  pick,
  type Same,
  seenAs,
  startAnswer,
  taken,
  tellApart,
  twinsOf,
  typedByHand,
} from './purchases';
import { PURCHASING_ES as T } from './purchasingStrings';
import { Sums } from './Sums';

const G = T.gasto;
const M = T.mismo;
/** The order the invoice is a delivery of (null: of none), and what was offered when it was said:
 * '' when it was not asked, as the invoice takes a delivery of it. */
interface OfOrder {
  id: string | null;
  lines: ReturnType<typeof linesSeen>;
  offered: string;
}
/** What the invoice may repeat or complete. */
interface Near {
  typed: Came[];
  orders: PurchaseOrder[];
}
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
    ofOrder: OfOrder | null;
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
  const readNear = async (): Promise<Near> => {
    const { supplier_id } = purchase;
    const [bought, received, orders] = await Promise.all([
      api.listAll('listPurchases', {
        query: {
          location_id: draft.place,
          status: 'confirmed',
          start: before(purchase.document_date, NEAR_DAYS),
          end: before(purchase.document_date, -NEAR_DAYS),
        },
      }),
      // what came of an order counts for it whatever the day, so it is asked before the order
      // shortcut: the 100 newest, as each one is a question; ask of all at once if they are ever more
      api.call('listPurchases', {
        query: { location_id: draft.place, deliveries_for: purchase.id, limit: 100 },
      }),
      api.listAll('listPurchaseOrders', {
        query: { location_id: draft.place, status: 'pending' },
      }),
    ]);
    const all = new Map([...bought, ...received.items].map((p) => [p.id, p]));
    return {
      typed: typedByHand(ofSupplier([...all.values()], supplier_id)),
      orders: ofSupplier(orders, supplier_id),
    };
  };
  const near = useServerData(readNear, purchase.id, onExpired, INVENTORY_ES.errores.cargar);
  /** What somebody else did while this was open, to be answered. */
  const [late, setLate] = useState<string | null>(null);
  const [ofOrder, setOfOrder] = useState<OfOrder | null>(() => draft.saved?.ofOrder ?? null);
  const [recount, setRecount] = useState<Recount>(() => draft.saved?.recount ?? {});
  /** The invoice had no answer: nothing can change until this very one is answered. */
  const [doubt, setDoubt] = useState(() => draft.saved?.doubt ?? false);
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

  const keep = (next: {
    answers?: readonly Answer[];
    method?: PaymentMethod;
    same?: Same;
    recount?: Recount;
    ofOrder?: OfOrder | null;
    doubt?: boolean;
  }) => {
    const saved = { answers, method, same, recount, ofOrder, doubt, ...next };
    unfinished.set(draft.place, { ...draft, saved });
    setAnswers(saved.answers);
    setMethod(saved.method);
    setSame(saved.same);
    setRecount(saved.recount);
    setOfOrder(saved.ofOrder);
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
  const twins = twinsOf(answers, near.data?.typed ?? []);
  const rows = purchase.lines.flatMap((line, n) => {
    const a = answers[n];
    const typed = twins[n] ?? [];
    // a save in doubt goes again as it went: nothing new can be answered
    const asks = doubt ? undefined : typed.find((t) => same[t.purchase.id] === undefined);
    return a === undefined ? [] : [{ line, a, i: pool.get(a.id ?? ''), typed, asks }];
  });
  /** Of a purchase asked at another line, and answered that it came apart. */
  const apart = (id: string | null) =>
    (near.data?.typed ?? []).filter(
      (t) => t.ingredientId === id && same[t.purchase.id] === 'apart',
    );
  const open = rows.filter(({ a, asks }) => !a.done || asks !== undefined);
  const ready = rows.filter(({ a, asks }) => a.done && asks === undefined);
  // Of the answers, not of the list just read: after a save whose answer was lost, what it cancelled
  // is no longer there.
  const repeated = Object.keys(same).filter((id) => same[id] !== 'apart');
  const spends = ready.some(({ a }) => a.what === 'other' && a.category !== null);
  const unpaid = spends && method === null;
  /** The orders to ask about: once it is known what the invoice is, and what it repeats. */
  const askable = (now: Near | null): PurchaseOrder[] =>
    now === null || open.length > 0 || Object.values(same).includes('order')
      ? []
      : offered(answers, now.orders);
  const orders = askable(near.data);
  /** "Ayer: 8 kg de Jitomate": when it was made, and what it asked for of what the invoice brings;
   * with "(recibido 5 kg)", so that what already came is not linked again. Of two that read the
   * same, also what else they asked for, or the hour. */
  const orderTexts = tellApart(
    orders.map((o) => {
      const says = (lines: PurchaseOrder['lines']) =>
        lines.map((l) => {
          const [asked, came] = [l.qty_base, l.received_base].map((q) => micro(q) ?? 0n);
          const text = (q = 0n) => qtyText(q, l.base_unit);
          return T.suPedido.de(text(asked), l.ingredient_name, came === 0n ? null : text(came));
        });
      const brings = (l: PurchaseOrder['lines'][number]) =>
        rows.some(({ a }) => a.what === 'ingredient' && a.id === l.ingredient_id);
      const goods = says(o.lines.filter(brings));
      const rest = says(o.lines.filter((l) => !brings(l)));
      const day = dayText(businessDay(o.created_at), today);
      const short = T.suPedido.uno(day, goods);
      return [
        short,
        rest.length === 0 ? short : short + T.suPedido.ademas(rest),
        T.suPedido.uno(`${day}, ${hourText(o.created_at)}`, goods),
        T.suPedido.uno(`${day}, ${hourText(o.created_at, true)}`, goods),
      ];
    }),
  );
  /** What the invoice does not bring of what it cancels. */
  const stays = (typed: readonly Came[]) => {
    const rest = taken(typed, same).flatMap((t) => notBrought(answers, t.purchase));
    return rest.length === 0 ? [] : [M.seQueda([...new Set(rest)].map((x) => pool.get(x)?.name))];
  };
  const said = ofOrder !== null && ofOrder.offered === seenAs(orders) ? ofOrder : null;
  /** Not asked: the order of what the invoice takes. It is said as it was seen, so that nobody
   * receives it or cancels it meanwhile without it being known. */
  const ofTaken = (now: Near | null): OfOrder | null => {
    const o = now === null ? undefined : orderOf(taken(now.typed, same), now.orders);
    return o === undefined ? null : { id: o.id, lines: linesSeen(o), offered: '' };
  };
  const unordered = orders.length > 0 && said === null && !doubt;

  /** The next question, or the button that saves when there is none. */
  const next = () => {
    requestAnimationFrame(() => {
      const to =
        page.current?.querySelector<HTMLElement>('.buy-ask :is(input, button)') ??
        page.current?.querySelector<HTMLElement>('.buy-order input') ??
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
    if (open.length > 0 || unpaid || unordered) {
      setTried(true);
      requestAnimationFrame(() => {
        page.current?.querySelector<HTMLElement>('.is-bad :is(input, button)')?.focus();
      });
      return;
    }
    setLate(null);
    save(async () => {
      const { id } = purchase;
      const counted = { ...recount };
      const sent = doubt || orders.length > 0 ? ofOrder : ofTaken(near.data);
      // A save in doubt that did arrive goes again as it went, though things are not the same by
      // now. One that did not is saved as any other; if it arrives late, the server refuses the
      // second one while something that it cancels still stands.
      const again =
        doubt &&
        (await api.call('getPurchase', { path: { id } }).then(
          (p) => p.status !== 'draft',
          (error: unknown) => {
            if (noAnswer(error)) throw error;
            return true; // refused: the save says why
          },
        ));
      if (!again) {
        if (doubt) keep({ doubt: false }); // nothing was saved, whatever comes next
        const now = await readNear();
        const typedNow = twinsOf(answers, now.typed).flat();
        const repeats = typedNow.some((t) => same[t.purchase.id] === undefined);
        const changed =
          sent?.offered === '' &&
          taken(now.typed, same).some((t) => t.purchase.purchase_order_id === sent.id) &&
          JSON.stringify(ofTaken(now)) !== JSON.stringify(sent);
        if (
          repeats ||
          changed ||
          seenAs(askable(now)) !==
            (sent === null || sent.offered === '' ? seenAs([]) : sent.offered)
        ) {
          near.change(() => now);
          setLate(repeats ? M.nueva : T.suPedido.cambio);
          throw new Error('something changed while this was open');
        }
        // What was counted since already has these goods, and the invoice adds them to it.
        for (const typedId of repeated) {
          const typed = await api.call('getPurchase', { path: { id: typedId } });
          if (typed.status === 'confirmed') counted[typedId] = typed.cancel?.stock_stays ?? [];
        }
        keep({ recount: counted, ofOrder: sent, doubt: false });
      }
      try {
        await api.call('confirmPurchase', {
          path: { id },
          body: {
            lines: rows.map(({ line, a, i }) => decision(line, a, i)),
            payment_method: spends ? method : null,
            location_id: draft.place,
            same_goods: repeated,
            purchase_order: sent?.id == null ? null : { id: sent.id, lines: sent.lines },
          },
        });
      } catch (error) {
        if (noAnswer(error)) keep({ recount: counted, ofOrder: sent, doubt: true });
        else if (refused(error)) {
          // what is not there any more is not asked, and cannot be the same goods
          const now = await readNear().catch(() => null);
          const stands = new Set(now?.typed.map((t) => t.purchase.id));
          const still = Object.entries(same).filter(([x]) => now === null || stands.has(x));
          keep({
            recount: counted,
            ofOrder: sent,
            doubt: false,
            same: Object.fromEntries(still),
          });
          if (now !== null) near.change(() => now);
        }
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
      const names = new Set(rows.map(({ i }) => i?.name));
      const toCount = new Set(
        repeated.flatMap((typedId) => counted[typedId] ?? []).filter((x) => names.has(x)),
      );
      if (toCount.size > 0) {
        toast.warning(M.contar([...toCount]), {
          duration: Infinity,
          action: { label: M.entendido, onClick: () => undefined },
        });
      }
      if (again) {
        // it was saved a while ago: what somebody typed since was never asked about
        void readNear()
          .then(({ typed }) => {
            const twice = rows.filter(({ a }) =>
              typed.some(
                (t) =>
                  a.what === 'ingredient' &&
                  t.ingredientId === a.id &&
                  same[t.purchase.id] === undefined,
              ),
            );
            if (twice.length === 0) return;
            toast.warning(M.sigue([...new Set(twice.map(({ i }) => i?.name ?? ''))]), {
              duration: Infinity,
              action: { label: M.entendido, onClick: () => undefined },
            });
          })
          .catch(() => undefined); // the invoice is saved all the same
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
                      onAnswer={(yes) => {
                        const { id, purchase_order_id: order } = asks.purchase;
                        const is = !yes ? 'apart' : order == null ? 'same' : 'order';
                        keep({ same: { ...same, [id]: is } });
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
                        ? [
                            enters(line, a, i),
                            ...told([...typed, ...apart(a.id)], same),
                            ...(open.length === 0 ? stays(typed) : []),
                          ].join('. ')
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
                      const again = near.data?.typed.filter((t) => t.ingredientId === a.id) ?? [];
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
        {orders.length > 0 && (!doubt || said !== null) && (
          <div className={tried && unordered ? 'buy-order is-bad' : 'buy-order'}>
            <Field
              label={T.suPedido.pregunta}
              error={tried && unordered ? T.errorAclara : undefined}
            >
              <Pick
                label={T.suPedido.pregunta}
                options={[
                  ...orders.map((o, n) => [o.id, orderTexts[n] ?? ''] as const),
                  ['', T.suPedido.ninguno] as const,
                ]}
                value={said === null ? null : (said.id ?? '')}
                invalid={tried && unordered}
                onChange={(value) => {
                  const o = orders.find((x) => x.id === value);
                  keep({
                    ofOrder: {
                      id: o?.id ?? null,
                      lines: o === undefined ? [] : linesSeen(o),
                      offered: seenAs(orders),
                    },
                  });
                }}
              />
            </Field>
          </div>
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
            {late ?? (doubt ? INVENTORY_ES.errores.sinRespuesta : failure)}
          </p>
        )}
        {near.data === null && !doubt ? (
          <Loading failed={near.failed} reload={near.reload} />
        ) : (
          <p role="status">{T.faltan(open.length, unpaid, unordered)}</p>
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
  const says = typed.flatMap((t) => {
    if (same[t.purchase.id] === 'apart') return [M.seSuma];
    return taken([t], same).length === 0 ? [] : [M.seCancela];
  });
  return [...new Set(says)];
}

/** The same goods were typed by hand around this date: are they these? */
function Twin({
  line,
  ingredient: i,
  typed,
  today,
  tried,
  onAnswer,
}: {
  line: PurchaseLine;
  ingredient: Ingredient;
  typed: Came;
  today: string;
  tried: boolean;
  onAnswer: (yes: boolean) => void;
}) {
  const { document_date, total } = typed.purchase;
  return (
    <div className="buy-ask">
      <Says line={line} />
      {tried && (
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
      <div className="buy-answers">
        <button
          type="button"
          className="btn btn-outline is-yes"
          onClick={() => {
            onAnswer(true);
          }}
        >
          {M.si}
        </button>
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
