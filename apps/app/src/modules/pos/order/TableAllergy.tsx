import type { Allergen, Order } from '@tamal/api-client';
import { tableAllergyOf } from '@tamal/tickets';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ALLERGENS } from '../../../local/allergyDocs';
import { useOrderCommands } from '../../../local/orderStore';
import { sentToKitchen } from '../../../local/tableAllergyDocs';
import { useOrderWaiting } from '../../../local/useOrderWaiting';
import type { PinKeys } from '../../../pin/pinCrypto';
import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import { usePosContext } from '../PosContext';
import {
  ClearPin,
  MarkedChips,
  type Removable,
  removablesOf,
  useUndoClear,
} from './TableAllergyRemove';
import { COMMON_ALLERGENS, dishAllergy } from './allergy';
import { NOTE_MAX } from './noteParts';
import '../orderSheet.css';
import './tableAllergy.css';

const T = S.pos.tableAllergy;

/** The table's allergy in words ("Cacahuate, Fresa"), or null when none is marked. */
export function tableAllergyText(order: Pick<Order, 'events'> | null): string | null {
  const table = order === null ? null : tableAllergyOf(order);
  return table === null ? null : (dishAllergy({}, table)?.text ?? null);
}

/**
 * #1775 (proposed, recommended default, waiter loop r39): "Alergia" in the order's header. It
 * opens a sheet with the common allergens, the rest of the list and "Otra" with a field; "Marcar
 * alergia" adds one `table_allergy` mark, and every dish of the table (sent or not) shows it on
 * Cocina and the kitchen paper. Marked, the header button reads "Alergia: Cacahuate" in red and
 * opens the same sheet to add more; nothing takes a mark off (the safe side).
 */
// TODO: #1781 show the waiter that the kitchen checked the table's allergy.
export function TableAllergyButton({
  order,
  pending = false,
}: {
  order: Order;
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const text = tableAllergyText(order);
  const commands = useOrderCommands();
  // TM-2089: "Deshacer" for a mark taken off before Enviar: it marks it again.
  const undoing = useUndoClear(async (input) => {
    await commands?.markTableAllergy(order.id, {
      allergens: input.allergens as Allergen[],
      other: input.other,
    });
  });
  return (
    <>
      {undoing.offer !== null && (
        <div className="pos-table-allergy-toast" role="status" data-testid="table-allergy-undo">
          <span>{T.removed(undoing.offer.name)}</span>
          <button
            type="button"
            className="pos-table-allergy-undo"
            data-testid="table-allergy-undo-button"
            onClick={() => {
              void undoing.undo();
            }}
          >
            {T.undo}
          </button>
        </div>
      )}
      <button
        type="button"
        className={`pos-table-allergy${text === null ? '' : ' is-marked'}`}
        data-testid="table-allergy"
        disabled={pending}
        aria-label={text === null ? T.title : T.banner(text)}
        title={text === null ? T.title : T.banner(text)}
        onClick={() => {
          setOpen(true);
        }}
      >
        <Icon name="alert" />
        <span>{text === null ? T.open : T.marked(text)}</span>
      </button>
      {open && (
        <TableAllergySheet
          order={order}
          onRemoved={undoing.show}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/** The chips of the sheet: the common allergens first, then the rest of the list. */
const CHOICES: readonly Allergen[] = [
  ...COMMON_ALLERGENS,
  ...ALLERGENS.filter((a) => !COMMON_ALLERGENS.includes(a)),
];

function TableAllergySheet({
  order,
  onRemoved,
  onClose,
}: {
  order: Order;
  /** TM-2089: a mark came off before Enviar: the button offers "Deshacer". */
  onRemoved: (item: Removable) => void;
  onClose: () => void;
}) {
  const commands = useOrderCommands();
  const pos = usePosContext();
  const outboxed = useOrderWaiting(order.id);
  const marked = removablesOf(order, pos?.deviceId ?? null, outboxed);
  const waiting = marked.filter((item) => item.pending === true);
  const unconfirmed = marked.filter((item) => item.unconfirmed === true);
  const sent = sentToKitchen(order);
  // After Enviar the "×" asks a manager's PIN, on the pad in this same sheet.
  const [target, setTarget] = useState<Removable | null>(null);
  const remove = async (item: Removable) => {
    if (commands === null) return;
    if (sent) {
      setTarget(item);
      return;
    }
    setError(null);
    try {
      await commands.clearTableAllergy(order.id, item.input);
      onRemoved(item);
      onClose();
    } catch {
      setError(T.removeFailed);
    }
  };
  const approve = useCallback(
    async (who: { id: string }, keys: PinKeys) => {
      if (commands === null || target === null) return;
      await commands.clearTableAllergy(order.id, target.input, { staffId: who.id, keys });
      onClose();
    },
    [commands, order.id, target, onClose],
  );
  const formId = useId();
  const [chosen, setChosen] = useState<readonly Allergen[]>([]);
  const [other, setOther] = useState(false);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (other) field.current?.focus();
  }, [other]);
  const words = other ? typed.trim() : '';
  const ready = chosen.length > 0 || words !== '';
  const save = async () => {
    if (!ready || saving || commands === null) return;
    setSaving(true);
    setError(null);
    try {
      await commands.markTableAllergy(order.id, {
        allergens: chosen,
        other: words === '' ? null : words,
      });
      onClose();
    } catch {
      setError(T.failed);
      setSaving(false);
    }
  };
  return (
    <Sheet
      onClose={onClose}
      title={T.title}
      subtitle={T.sub}
      footer={
        target === null ? (
          <button
            type="submit"
            form={formId}
            className="btn btn-primary btn-pos pos-submit"
            aria-disabled={!ready || saving}
          >
            <span>{ready ? T.save : T.pickOne}</span>
          </button>
        ) : undefined
      }
    >
      {target !== null && pos !== null ? (
        <ClearPin
          authority={pos.authority}
          item={target}
          onApprove={approve}
          onBack={() => {
            setTarget(null);
          }}
        />
      ) : (
        <form
          id={formId}
          className="pos-item-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {marked.length > 0 && (
            <>
              <p className="pos-table-allergy-already" data-testid="table-allergy-already">
                {T.already}
              </p>
              <MarkedChips
                items={marked}
                disabled={saving}
                onRemove={(item) => void remove(item)}
              />
              {waiting.length > 0 && (
                <p className="pos-table-allergy-pending" data-testid="table-allergy-pending">
                  {T.pending(waiting.map((item) => item.name))}
                </p>
              )}
              {unconfirmed.length > 0 && (
                <p className="pos-table-allergy-pending" data-testid="table-allergy-unconfirmed">
                  {T.unconfirmed}
                </p>
              )}
            </>
          )}
          <div className="pos-allergy" role="group" aria-label={T.title}>
            <div className="pos-allergy-chips">
              {CHOICES.map((allergen) => {
                const on = chosen.includes(allergen);
                const name = S.pos.dishInfo.allergen[allergen];
                return (
                  <button
                    key={allergen}
                    type="button"
                    className="pos-chip is-allergy"
                    aria-pressed={on}
                    onClick={() => {
                      setChosen(on ? chosen.filter((a) => a !== allergen) : [...chosen, allergen]);
                    }}
                  >
                    {name}
                  </button>
                );
              })}
              <button
                type="button"
                className="pos-chip is-allergy"
                aria-pressed={other}
                onClick={() => {
                  setOther(!other);
                }}
              >
                {T.other}
              </button>
            </div>
          </div>
          {other && (
            <div className="pos-group">
              <label className="pos-label" htmlFor={`${formId}-other`}>
                {T.otherLabel}
              </label>
              <input
                id={`${formId}-other`}
                ref={field}
                className="pos-input"
                type="text"
                value={typed}
                maxLength={NOTE_MAX}
                placeholder={T.otherPlaceholder}
                autoComplete="off"
                enterKeyHint="done"
                onChange={(event) => {
                  setTyped(event.target.value);
                }}
              />
            </div>
          )}
          <p className="pos-table-allergy-keep">{sent ? T.keepAfter : T.keepBefore}</p>
          {error !== null && (
            <p className="pos-table-allergy-error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </Sheet>
  );
}
