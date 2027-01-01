import type { Order } from '@tamal/api-client';
import { allergyParts, tableAllergyOf } from '@tamal/tickets';
import { useCallback, useEffect, useState } from 'react';
import { clearCounts } from '../../../local/allergyClearOwed';
import type { TableAllergyClearInput } from '../../../local/tableAllergyDocs';
import { type Authority, approverMode } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { messageOf } from '../useOrderActions';
import { useManagerPin } from './useManagerPin';

const T = S.pos.tableAllergy;

/** What one "×" takes off: a code of the list or a typed word, and how it reads. */
export interface Removable {
  name: string;
  input: TableAllergyClearInput;
  /** A clear this tablet made after Enviar waits for the server: still shown, no "×". */
  pending?: boolean;
  /** The server answered the clear and it still does not count: a manager must clear it again. */
  unconfirmed?: boolean;
}

/** What the clears that do not count (yet) take off: its codes and lower-case words. */
interface Taken {
  codes: Set<string>;
  words: Set<string>;
}

/**
 * The clears that do not count: pending (this tablet's, while the server has not answered the
 * order: `waiting`) or unconfirmed (the server answered and marked it, or another tablet's, and no
 * manager vouched). Each says what it takes off.
 */
function notCountingOf(
  order: Pick<Order, 'events'>,
  deviceId: string | null,
  waiting: boolean,
): { pending: Taken; unconfirmed: Taken } {
  const pending: Taken = { codes: new Set(), words: new Set() };
  const unconfirmed: Taken = { codes: new Set(), words: new Set() };
  for (const event of order.events ?? []) {
    if (event.kind !== 'table_allergy_cleared' || event.unproven !== true) continue;
    if (clearCounts(order, event.id)) continue;
    const own = waiting && deviceId !== null && event.device_id === deviceId;
    const into = own ? pending : unconfirmed;
    const listed: unknown = event.data?.allergens;
    if (Array.isArray(listed)) {
      for (const code of listed) if (typeof code === 'string') into.codes.add(code);
    }
    for (const word of allergyParts(event.note)) into.words.add(word.toLowerCase());
  }
  return { pending, unconfirmed };
}

/**
 * The marked allergens and typed words of the table, each as a chip that can come off (TM-2089).
 * `waiting`: the order still sits in the outbox, so this tablet's clear has not been answered.
 */
export function removablesOf(
  order: Pick<Order, 'events'>,
  deviceId: string | null,
  waiting: boolean,
): Removable[] {
  const table = tableAllergyOf(order);
  if (table === null) return [];
  const { pending, unconfirmed } = notCountingOf(order, deviceId, waiting);
  return [
    ...table.allergens.map((code) => ({
      name: Object.hasOwn(S.pos.dishInfo.allergen, code)
        ? ((S.pos.dishInfo.allergen as Record<string, string>)[code] ?? code)
        : code,
      input: { allergens: [code], others: [] },
      pending: pending.codes.has(code),
      unconfirmed: !pending.codes.has(code) && unconfirmed.codes.has(code),
    })),
    ...table.others.map((word) => ({
      name: word,
      input: { allergens: [], others: [word] },
      pending: pending.words.has(word.toLowerCase()),
      unconfirmed:
        !pending.words.has(word.toLowerCase()) && unconfirmed.words.has(word.toLowerCase()),
    })),
  ];
}

/** "Ya marcada" with a chip and an "×" for each mark. */
export function MarkedChips({
  items,
  disabled,
  onRemove,
}: {
  items: readonly Removable[];
  disabled: boolean;
  onRemove: (item: Removable) => void;
}) {
  return (
    <ul className="pos-table-allergy-marked" data-testid="table-allergy-marked">
      {items.map((item) => (
        <li key={item.name} className="pos-table-allergy-mark">
          <span>{item.name}</span>
          {item.pending !== true && (
            <button
              type="button"
              className="pos-table-allergy-x"
              aria-label={T.remove(item.name)}
              data-testid="table-allergy-remove"
              disabled={disabled}
              onClick={() => {
                onRemove(item);
              }}
            >
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * After Enviar: the manager's PIN pad for taking one allergy off. A right PIN calls `onKeys`
 * (the sheet saves the clear with its proof) and the last digit applies it.
 */
export function ClearPin({
  authority,
  item,
  onApprove,
  onBack,
}: {
  authority: Authority;
  item: Removable;
  onApprove: Parameters<typeof useManagerPin>[3];
  onBack: () => void;
}) {
  const mode = approverMode(authority.managers);
  const pin = useManagerPin(authority, authority.managers, true, onApprove, mode === 'pin');
  const { manager, ready, waitMs } = pin;
  return (
    <section className="pos-void-pad pos-table-allergy-pin" data-ready={ready}>
      {authority.managers.length === 0 && (
        <p className="pos-ticket-error" role="alert">
          <span>{S.pos.voidSheet.noManagers}</span>
        </p>
      )}
      {mode === 'pick' && (
        <div className="pos-group" role="radiogroup" aria-label={S.pos.voidSheet.who}>
          <div className="pos-quick">
            {authority.managers.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={manager?.id === p.id}
                disabled={pin.busy}
                className="pos-chip"
                onClick={() => {
                  pin.setManager(p);
                }}
              >
                {p.display_name}
              </button>
            ))}
          </div>
        </div>
      )}
      <PinPad
        length={pin.padSize}
        typed={pin.typed}
        disabled={!ready || pin.busy || waitMs > 0}
        shake={pin.shake}
        message={
          pin.busy
            ? S.lock.checking
            : ready
              ? (pin.message ?? T.managerPin(item.name))
              : S.pos.voidSheet.who
        }
        wait={
          waitMs > 0
            ? {
                caption:
                  pin.pickedName === '' ? S.pos.voidSheet.waitAny : S.lock.wait(pin.pickedName),
                time: clock(waitMs),
              }
            : null
        }
        onDigit={pin.onDigit}
        onErase={pin.onErase}
      />
      <button type="button" className="btn btn-pos" onClick={onBack} disabled={pin.busy}>
        {T.back}
      </button>
    </section>
  );
}

/** How long "Deshacer" stays after a mark came off before Enviar. */
export const UNDO_CLEAR_MS = 6_000;

/**
 * "Se quitó la alergia a Nueces · Deshacer": offered 6 s after a waiter took a mark off before
 * Enviar; "Deshacer" marks it again (a new mark).
 */
export function useUndoClear(
  mark: (input: { allergens: string[]; other: string | null }) => Promise<void>,
) {
  const [offer, setOffer] = useState<Removable | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (offer === null) return;
    const timer = window.setTimeout(() => {
      setOffer(null);
    }, UNDO_CLEAR_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [offer]);
  const undo = useCallback(async () => {
    if (offer === null) return;
    const [word] = offer.input.others;
    try {
      await mark({ allergens: [...offer.input.allergens], other: word ?? null });
      setOffer(null);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }, [offer, mark]);
  return { offer, error, show: setOffer, undo };
}
