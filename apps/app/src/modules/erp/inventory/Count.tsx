import { useState } from 'react';
import { type Ingredient, isApiError, newIdempotencyKey } from '@tamal/api-client';
import { keepDraft, readDraft } from './countDraft';
import { INVENTORY_ES as T } from './inventoryStrings';
import { Find, FormSheet, type InventoryAccess, Num, sayWithUndo, useSave } from './kit';
import {
  big,
  type Change,
  countChanges,
  haveText,
  type Item,
  matches,
  micro,
  qtyText,
  stockItems,
  wire,
  wireUnit,
} from './rules';

/** Contar: type what there is, see what changes, save. What is left empty stays as it was. */
export function Count({
  access,
  place,
  items,
  ingredients,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  items: readonly Item[];
  ingredients: readonly Ingredient[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const [typed, setTyped] = useState(
    // an ingredient archived since then is not in the list any more
    () => new Map([...readDraft(place)].filter(([id]) => items.some((i) => i.id === id))),
  );
  const [text, setText] = useState('');
  const [step, setStep] = useState<'leave' | { changes: Change[] } | null>(null);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);
  const { saving, failure, save } = useSave(onExpired);

  const put = (id: string, value: string) => {
    const next = new Map(typed);
    if (micro(value) === null) next.delete(id);
    else next.set(id, value);
    keepDraft(place, next);
    setTyped(next);
  };
  const leave = () => {
    keepDraft(place, new Map());
    onClose();
  };
  const back = () => {
    setStep(null);
  };
  /** Against the stock of now: dishes were sold while someone counted. */
  const review = async () => {
    setAsking(true);
    setFailed(null);
    try {
      const stock = await api.listAll('listStock', { query: { location_id: place } });
      setStep({ changes: countChanges(stockItems(ingredients, stock, place), typed) });
      setKey(newIdempotencyKey());
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else {
        setFailed(isApiError(error) && !error.unreachable ? error.messageEs : T.errores.cargar);
      }
    } finally {
      setAsking(false);
    }
  };
  const submit = (changes: Change[]) => {
    save(async () => {
      const made = await api.call('createQuickCount', {
        body: {
          location_id: place,
          lines: items.flatMap((i) => {
            const qty = micro(typed.get(i.id));
            return qty === null
              ? []
              : [
                  {
                    ingredient_id: i.id,
                    entries: [{ qty: wire(qty), unit: wireUnit(big(i.unit)) }],
                  },
                ];
          }),
        },
        idempotencyKey: key,
      });
      sayWithUndo(
        T.avisos.conteoGuardado(changes.length),
        T.avisos.conteoDeshecho,
        () => api.call('undoCount', { path: { id: made.id } }),
        onSaved,
        ...[...typed.keys()].map((id) => `count-${id}`),
      );
      onSaved();
      leave();
    });
  };

  const list = items.filter((i) => matches(i.name, text));
  const n = typed.size;
  return (
    <>
      <header className="inv-top is-count">
        <div>
          <h2>{T.contar.titulo}</h2>
          <p className="hint">{T.contar.ayuda}</p>
        </div>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => {
            if (n > 0) setStep('leave');
            else leave();
          }}
        >
          {T.shell.cancelar}
        </button>
      </header>
      <div className="inv-tools">
        <Find label={T.contar.buscar} value={text} onChange={setText} />
      </div>
      <div
        className="inv-list"
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          const inputs = [...e.currentTarget.querySelectorAll('input')];
          inputs[inputs.indexOf(e.target as HTMLInputElement) + 1]?.focus();
        }}
      >
        <ul aria-label={T.a11y.listaInsumos}>
          {list.map((i) => (
            <li key={i.id} className="inv-row is-count">
              <b>{i.name}</b>
              <span className="inv-unit">
                <CountInput
                  label={T.a11y.cantidadContada(i.name, big(i.unit))}
                  value={typed.get(i.id) ?? ''}
                  onValue={(value) => {
                    put(i.id, value);
                  }}
                />
                <i>{big(i.unit)}</i>
              </span>
            </li>
          ))}
        </ul>
        {list.length === 0 && <p className="inv-empty">{T.vacios.sinResultados(text)}</p>}
      </div>
      <footer className="inv-bottom">
        {failed !== null && (
          <p className="field-error" role="alert">
            {failed}
          </p>
        )}
        <p role="status">{T.contar.contados(n, items.length)}</p>
        <button
          type="button"
          className="btn btn-primary"
          disabled={n === 0 || asking}
          onClick={() => {
            void review();
          }}
        >
          {asking ? T.shell.cargando : T.contar.revisar}
        </button>
      </footer>
      {step === 'leave' && (
        <FormSheet
          title={T.avisos.salirTitulo}
          main={T.avisos.quedarse}
          onSubmit={back}
          onClose={back}
          second={
            <button type="button" className="btn btn-outline" onClick={leave}>
              {T.avisos.salir}
            </button>
          }
        >
          <p>{T.avisos.salirConteo(n)}</p>
        </FormSheet>
      )}
      {step !== null && step !== 'leave' && (
        <FormSheet
          title={T.contar.revisionTitulo}
          main={T.contar.guardar}
          saving={saving}
          failure={failure}
          onSubmit={() => {
            submit(step.changes);
          }}
          onClose={back}
          second={
            <button type="button" className="btn btn-outline" disabled={saving} onClick={back}>
              {T.contar.seguir}
            </button>
          }
        >
          <p className="hint">
            {[
              T.contar.cambian(step.changes.length),
              step.changes.length > 0 ? T.contar.iguales(n - step.changes.length) : '',
            ]
              .filter((s) => s !== '')
              .join('. ')}
          </p>
          <ul className="inv-moves" aria-label={T.a11y.listaCambios}>
            {step.changes.map(({ item, counted, diff }) => {
              const size = qtyText(diff < 0n ? -diff : diff, item.unit);
              return (
                <li key={item.id}>
                  <span>
                    <b>{item.name}</b>
                    <small>
                      {T.contar.debiaHaber} {haveText(item.have, item.unit)}. {T.contar.contaste}{' '}
                      {qtyText(counted, item.unit)}
                    </small>
                  </span>
                  {/* from below zero, the difference would tell the figure that is not shown */}
                  {item.have >= 0n && (
                    <b className="inv-diff">
                      {diff < 0n ? T.contar.deMenos(size) : T.contar.deMas(size)}
                    </b>
                  )}
                </li>
              );
            })}
          </ul>
        </FormSheet>
      )}
    </>
  );
}

/** Keeps a lone "." while it is typed: it is not a quantity yet. */
function CountInput({
  label,
  value,
  onValue,
}: {
  label: string;
  value: string;
  onValue: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  return (
    <Num
      enterKeyHint="next"
      label={label}
      value={text}
      onValue={(next) => {
        setText(next);
        onValue(next);
      }}
    />
  );
}
