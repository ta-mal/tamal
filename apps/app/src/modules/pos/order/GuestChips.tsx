import { useEffect, useRef, useState } from 'react';
import { S } from '../../../strings';
import { GuestPad } from './GuestPad';

/** One more than now, from 7, never past 99 (the race tests' "+" tap; the chip opens the pad). */
export function moreGuests(now: number | null): number {
  return Math.min(99, Math.max(7, (now ?? 0) + 1));
}

/**
 * "¿Cuántas personas?" (design 5.1, ERMO 2026-12-19, #1134): optional, one tap, no keyboard.
 * Chips 1 to 6 and "+", which opens a number pad for 7 to 99 (TM-2287). A tap on the chosen one
 * clears it. Ignoring the row is fine: it never blocks the order.
 */
export function GuestChips({
  guests,
  onChoose,
}: {
  guests: number | null;
  /** The count tapped, or null when the chosen chip was tapped again. */
  onChoose: (guests: number | null) => void;
}) {
  const big = guests !== null && guests > 6;
  const [padOpen, setPadOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const tapped = useRef(false);
  // A phone's bar drops this row once a number is chosen (#1219): the tap's focus goes to the
  // bar's button, which opens the sheet where the row is, instead of falling to the page.
  useEffect(() => {
    if (!tapped.current || row.current === null) return;
    tapped.current = false;
    const now = document.activeElement;
    if (
      row.current.offsetParent === null &&
      (now === document.body || (now !== null && row.current.contains(now)))
    ) {
      document.querySelector<HTMLElement>('.pos-ticket-bar')?.focus();
    }
  }, [guests]);
  return (
    <>
      <div
        ref={row}
        onClickCapture={() => {
          tapped.current = true;
        }}
        className="pos-guest-chips"
        role="group"
        aria-label={S.pos.orderScreen.guestsAsk}
        // A phone's bar drops the row once a number is chosen; the order's sheet still has it (#1219).
        data-chosen={guests === null ? undefined : ''}
      >
        <span className="pos-guest-ask">{S.pos.orderScreen.guestsAsk}</span>
        <span className="pos-guest-ask-short" aria-hidden="true">
          {S.pos.orderScreen.guestsAskShort}
        </span>
        <div className="pos-guest-row">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <button
              key={n}
              type="button"
              className="pos-chip"
              aria-pressed={guests === n}
              aria-label={S.pos.orderScreen.guestsChip(n)}
              onClick={() => {
                onChoose(guests === n ? null : n);
              }}
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            className="pos-chip"
            aria-pressed={big}
            aria-label={S.pos.orderScreen.guestsMore}
            onClick={() => {
              setPadOpen(true);
            }}
          >
            {big ? `${String(guests)}+` : '+'}
          </button>
        </div>
      </div>
      {padOpen && (
        <GuestPad
          onOk={(n) => {
            setPadOpen(false);
            onChoose(n);
          }}
          onClose={() => {
            setPadOpen(false);
          }}
        />
      )}
    </>
  );
}
