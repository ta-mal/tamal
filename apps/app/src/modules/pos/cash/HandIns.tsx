import { useRef, useState } from 'react';
import type { Centavos } from '@tamal/api-client';
import type { OtherHandIn } from '../../../local/crossHandIns';
import type { DeskHandIn, DeskTipsOwed } from '../../../local/shiftStore';
import { formatCentavos, S } from '../../../strings';
import { messageOf } from '../useOrderActions';

const T = S.pos.cash;

/** One waiter's row: her cash of this shift and (#1511) what she charged into other open shifts. */
interface Row {
  staffId: string;
  name: string;
  pending: number;
  elsewhere: { cashier: string | null; amount: number }[];
  /** #1576: her card tips "Recibir" pays from the drawer. */
  tips: number;
  /** #1632: her cash tips taken at the register "Recibir" pays from the drawer. */
  cashTips: number;
  /** #1708 (proposed, "spei-caja"): her transfer tips, paid the same way. */
  transferTips: number;
  /** #1708: her voucher and "Otro" tips, paid the same way. */
  otherTips: number;
}

/** #1632, #1708: which tips a row pays, for its words: the one kind, or "mixed". */
function kindsOf(row: Row): 'card' | 'cash' | 'transfer' | 'other' | 'mixed' {
  const kinds = (
    [
      ['card', row.tips],
      ['cash', row.cashTips],
      ['transfer', row.transferTips],
      ['other', row.otherTips],
    ] as const
  ).filter(([, amount]) => amount > 0);
  const [only] = kinds;
  if (kinds.length > 1) return 'mixed';
  return only === undefined ? 'card' : only[0];
}

function rowsOf(
  own: readonly DeskHandIn[],
  others: readonly OtherHandIn[],
  names: ReadonlyMap<string, string>,
  tips: readonly DeskTipsOwed[] = [],
): Row[] {
  const rows = new Map<string, Row>();
  const rowOf = (staffId: string): Row => {
    const found = rows.get(staffId);
    if (found !== undefined) return found;
    const fresh = {
      staffId,
      name: names.get(staffId) ?? T.unknownWaiter,
      pending: 0,
      elsewhere: [],
      tips: 0,
      cashTips: 0,
      transferTips: 0,
      otherTips: 0,
    };
    rows.set(staffId, fresh);
    return fresh;
  };
  for (const h of own) {
    const row = rowOf(h.staffId);
    row.name = h.name ?? row.name;
    row.pending += h.pending;
  }
  for (const o of others) {
    const row = rowOf(o.hand.staffId);
    row.pending += o.hand.pending;
    row.elsewhere.push({ cashier: names.get(o.openedBy) ?? null, amount: o.hand.pending });
  }
  for (const t of tips) {
    const row = rowOf(t.staffId);
    row.name = t.name ?? row.name;
    row.tips += t.card;
    row.cashTips += t.cash;
    row.transferTips += t.transfer;
    row.otherTips += t.other;
  }
  return [...rows.values()];
}

/**
 * #1449 (proposed, recommended default "entrega-caja"): the cash waiters took at the table that
 * they have not handed over yet. One tap on "Recibir" moves what a waiter holds into the drawer's
 * count (a cash-in that names her). Not a shortage: it was never in the drawer. #1511 (proposed,
 * "cualquier-turno"): with what her tablet charged into another open shift of the location, said
 * on her row; the same tap receives it too. #1576 (proposed, "propina-tuya"): her row also says
 * the card tips the same tap pays her from the drawer, before it; a waiter owed only card tips
 * has a row whose tap pays them. #1632 (proposed, "como-tarjeta"): and the cash tips taken at the
 * register on her tables, said on their own line. #1708 (proposed, "spei-caja"): and her transfer,
 * voucher and "Otro" tips, each kind on its own line.
 */
export function HandIns(props: {
  handIns: readonly DeskHandIn[];
  others?: readonly OtherHandIn[];
  tips?: readonly DeskTipsOwed[];
  staffNames?: ReadonlyMap<string, string>;
  onReceive: (staffId: string) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const rows = rowsOf(
    props.handIns,
    props.others ?? [],
    props.staffNames ?? new Map(),
    props.tips ?? [],
  );
  if (rows.length === 0) return null;
  const receive = (staffId: string) => {
    // a ref, not the state: two taps in one frame must receive it once
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(staffId);
    setError(null);
    props.onReceive(staffId).then(
      () => {
        inFlight.current = false;
        setBusy(null);
      },
      (failure: unknown) => {
        setError(messageOf(failure));
        inFlight.current = false;
        setBusy(null);
      },
    );
  };
  return (
    <div className="cash-handins" data-testid="cash-handins">
      <h3>{T.handInsTitle}</h3>
      <p className="cash-note">{T.handInsHint}</p>
      <ul>
        {rows.map((h) => (
          <li key={h.staffId} className="cash-row" data-testid="cash-handin">
            <span className="cash-what">
              <b>
                {h.pending > 0
                  ? T.handInOwes(h.name, formatCentavos(h.pending as Centavos))
                  : T.tipsOnlyOwed(h.name, kindsOf(h))}
              </b>
              {h.elsewhere.map((e, i) => (
                <small key={i} className="cash-note" data-testid="cash-handin-elsewhere">
                  {T.handInElsewhere(formatCentavos(e.amount as Centavos), e.cashier)}
                </small>
              ))}
              {h.tips > 0 && (
                <small className="cash-note cash-pay-tips" data-testid="cash-handin-tips">
                  {T.handInPayTips(formatCentavos(h.tips as Centavos))}
                </small>
              )}
              {h.cashTips > 0 && (
                <small className="cash-note cash-pay-tips" data-testid="cash-handin-cash-tips">
                  {T.handInPayCashTips(formatCentavos(h.cashTips as Centavos))}
                </small>
              )}
              {h.transferTips > 0 && (
                <small className="cash-note cash-pay-tips" data-testid="cash-handin-transfer-tips">
                  {T.handInPayTransferTips(formatCentavos(h.transferTips as Centavos))}
                </small>
              )}
              {h.otherTips > 0 && (
                <small className="cash-note cash-pay-tips" data-testid="cash-handin-other-tips">
                  {T.handInPayOtherTips(formatCentavos(h.otherTips as Centavos))}
                </small>
              )}
            </span>
            <button
              type="button"
              className="btn btn-primary btn-pos"
              aria-label={h.pending > 0 ? T.receiveAria(h.name) : T.payTipsAria(h.name, kindsOf(h))}
              disabled={busy !== null}
              onClick={() => {
                receive(h.staffId);
              }}
            >
              {/* TM-2298: the amount on the button: the cash "Recibir" takes in (the tips the
                  same tap pays out are on the lines above), or every tip "Pagar" pays */}
              {h.pending > 0
                ? T.receiveAmount(formatCentavos(h.pending as Centavos))
                : T.payTipsAmount(
                    formatCentavos(
                      (h.tips + h.cashTips + h.transferTips + h.otherTips) as Centavos,
                    ),
                  )}
            </button>
          </li>
        ))}
      </ul>
      {error !== null && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
