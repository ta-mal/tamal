import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { decimal, type Ingredient, type ReorderSuggestions } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { pesos } from '../costing/costing';
import { useBusinessDate } from '../finance/businessDay';
import { Field, FormSheet, type InventoryAccess, Num, useSave } from '../inventory/kit';
import { big, bigCost, haveText, micro, per, qtyText, wire } from '../inventory/rules';
import { ShareSheet } from '../ShareSheet';
import { PURCHASING_ES } from './purchasingStrings';
import {
  amountText,
  costOf,
  markShared,
  type OrderLine,
  orderLine,
  sharedOn,
  shareText,
  stepped,
  totalOf,
  unitWord,
} from './reorder';
import './order.css';

const T = PURCHASING_ES.pedido;

/** How much to keep of one ingredient at this branch. */
function Maximum({
  access,
  place,
  line,
  ingredient,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  line: OrderLine;
  ingredient: Ingredient;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [tried, setTried] = useState(false);
  const { saving, failure, save } = useSave(access.onExpired);
  const max = (micro(typed) ?? 0n) * per(line.unit);
  const bad = max <= line.min;
  return (
    <FormSheet
      title={T.maximo(line.name)}
      main={T.guardarMaximo}
      dirty={typed !== ''}
      saving={saving}
      failure={failure}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (bad) return;
        save(async () => {
          await access.api.call('updateIngredient', {
            path: { id: ingredient.id },
            body: {
              version: ingredient.version,
              levels: (ingredient.levels ?? []).map((l) =>
                l.location_id === place ? { ...l, max_qty: decimal(wire(max)) } : l,
              ),
            },
          });
          toast.success(T.maximoListo);
          onSaved();
          onClose();
        });
      }}
    >
      <Field
        label={T.maximoCampo}
        error={tried && bad ? T.maximoError(qtyText(line.min, line.unit)) : undefined}
      >
        <span className="order-max-field">
          <Num
            data-first=""
            label={`${T.maximoCampo} ${big(line.unit)}`}
            value={typed}
            onValue={setTyped}
            invalid={tried && bad}
          />
          {big(line.unit)}
        </span>
      </Field>
    </FormSheet>
  );
}

/** Pedido sugerido (#TM-204): what is under its minimum, one card and one message per supplier. */
export function Order({
  access,
  place,
  suggestions,
  ingredients,
  reload,
  onBack,
}: {
  access: InventoryAccess;
  place: string;
  suggestions: ReorderSuggestions;
  ingredients: readonly Ingredient[];
  reload: () => void;
  onBack: () => void;
}) {
  const today = useBusinessDate();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [changed, setChanged] = useState<ReadonlyMap<string, bigint>>(new Map());
  const [asking, setAsking] = useState<string | null>(null);
  const [sharing, setSharing] = useState<{ supplier: string | null; text: string } | null>(null);
  const [sent, setSent] = useState<ReadonlySet<string | null>>(new Set());
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const byId = new Map(ingredients.map((i) => [i.id, i]));
  const groups = suggestions.groups.map((g) => ({
    supplier: g.supplier_id ?? null,
    name: g.supplier_name ?? null,
    greeting: g.share_text_es.split('\n')[0] ?? '',
    rows: g.lines.flatMap((l) => {
      const ingredient = byId.get(l.ingredient_id);
      if (ingredient === undefined) return [];
      const line = orderLine(l, ingredient);
      return [{ line, ingredient, qty: changed.get(line.id) ?? line.qty, on: !off.has(line.id) }];
    }),
  }));
  const set = (id: string, qty: bigint) => {
    setChanged((c) => new Map(c).set(id, qty));
  };
  const maximum = groups.flatMap((g) => g.rows).find((r) => r.line.id === asking);

  return (
    <div className="order">
      <header className="order-top">
        <button type="button" className="btn btn-outline" onClick={onBack}>
          <Icon name="back" />
          {T.volver}
        </button>
        <h2 ref={title} tabIndex={-1}>
          {T.titulo}
        </h2>
      </header>
      {groups.length === 0 ? (
        <div className="inv-empty">
          <b>{T.vacio}</b>
          <p>{T.vacioTexto}</p>
        </div>
      ) : (
        <p className="hint">{T.ayuda}</p>
      )}
      {groups.map((g) => {
        const who = g.name ?? T.sinProveedor;
        const chosen = g.rows.filter((r) => r.on);
        const total = totalOf(chosen);
        const shared = sent.has(g.supplier) || sharedOn(place, g.supplier) === today;
        return (
          <section key={g.supplier ?? 'none'} className="order-card" aria-label={who}>
            <header>
              <h3>{who}</h3>
              <p className="hint">{g.name === null ? T.sinProveedorTexto : T.deUltima}</p>
            </header>
            <ul>
              {g.rows.map(({ line, qty, on }) => {
                const cost = costOf(line, qty);
                return (
                  <li key={line.id} className={on ? 'order-line' : 'order-line is-off'}>
                    <label className="order-tick">
                      <input
                        type="checkbox"
                        aria-label={T.incluir(line.name)}
                        checked={on}
                        onChange={() => {
                          setOff((o) => {
                            const next = new Set(o);
                            if (!next.delete(line.id)) next.add(line.id);
                            return next;
                          });
                        }}
                      />
                      <span>
                        <b>{line.name}</b>
                        <small>
                          {T.hay(haveText(line.have, line.unit))}
                          {line.price !== null &&
                            `. ${T.precio(bigCost(wire(line.price), line.unit), big(line.unit))}`}
                        </small>
                      </span>
                    </label>
                    <div className="order-how">
                      <div
                        className="order-step"
                        role="group"
                        aria-label={T.cantidad(line.name, unitWord(line))}
                      >
                        <button
                          type="button"
                          aria-label={T.menos(line.name)}
                          disabled={!on || stepped(line, qty, -1) === qty}
                          onClick={() => {
                            set(line.id, stepped(line, qty, -1));
                          }}
                        >
                          <Icon name="minus" />
                        </button>
                        <b role="status">{amountText(line, qty)}</b>
                        <button
                          type="button"
                          aria-label={T.mas(line.name)}
                          disabled={!on}
                          onClick={() => {
                            set(line.id, stepped(line, qty, 1));
                          }}
                        >
                          <Icon name="plus" />
                        </button>
                      </div>
                      {line.pack !== null && (
                        <small>{T.trae(line.pack.name, qtyText(line.pack.size, line.unit))}</small>
                      )}
                    </div>
                    <b className="mono order-cost">{cost === null ? T.sinCosto : pesos(cost)}</b>
                    {line.noMax && on && (
                      <p className="order-nomax">
                        <span>{T.sinMaximo(qtyText(line.min, line.unit))}</span>
                        {access.canWrite && (
                          <button
                            type="button"
                            onClick={() => {
                              setAsking(line.id);
                            }}
                          >
                            {T.ponerMaximo}
                          </button>
                        )}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            <footer>
              <span className="order-total">
                <small>{T.total}</small>
                <b className="mono">{total === null ? T.sinCosto : pesos(total)}</b>
              </span>
              {shared && (
                <span className="order-shared">
                  <Icon name="check" />
                  {T.compartido}
                </span>
              )}
              <button
                type="button"
                className="btn btn-primary"
                aria-label={T.compartirA(who)}
                onClick={() => {
                  if (chosen.length === 0) toast.error(T.elige);
                  else setSharing({ supplier: g.supplier, text: shareText(g.greeting, chosen) });
                }}
              >
                <Icon name="share" />
                {T.compartir}
              </button>
            </footer>
          </section>
        );
      })}
      {maximum !== undefined && (
        <Maximum
          access={access}
          place={place}
          line={maximum.line}
          ingredient={maximum.ingredient}
          onSaved={() => {
            setChanged((c) => {
              const next = new Map(c);
              next.delete(maximum.line.id);
              return next;
            });
            reload();
          }}
          onClose={() => {
            setAsking(null);
          }}
        />
      )}
      {sharing !== null && (
        <ShareSheet
          text={sharing.text}
          onClose={() => {
            setSharing(null);
          }}
          onShared={() => {
            markShared(place, sharing.supplier, today);
            setSent((s) => new Set(s).add(sharing.supplier));
          }}
        />
      )}
    </div>
  );
}
