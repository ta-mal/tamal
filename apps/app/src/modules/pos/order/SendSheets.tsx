import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';

/** "¿Salió la comanda de Cocina?" (design 5.3): a ticket that may have come out (#1038). */
export function UnsureSheet({
  station,
  printer,
  busy,
  onYes,
  onAgain,
  onClose,
}: {
  station: string;
  /** #1038: the other printer the ticket was sent to; left out, the station's own. */
  printer?: string | undefined;
  busy: boolean;
  /** "Sí, salió": the lines are marked sent. */
  onYes: () => void;
  /** "Reimprimir": a copy is printed and the lines are marked sent once it comes out. */
  onAgain: () => void;
  onClose: () => void;
}) {
  const T = S.pos.ticket;
  return (
    <Sheet
      onClose={onClose}
      title={printer === undefined ? T.printUnsure(station) : T.printUnsureAt(station, printer)}
    >
      <div className="pos-item-form" data-testid="print-unsure">
        <button type="button" className="btn btn-primary btn-pos" disabled={busy} onClick={onYes}>
          {T.printUnsureYes}
        </button>
        <button type="button" className="btn btn-outline btn-pos" disabled={busy} onClick={onAgain}>
          {T.printUnsureAgain}
        </button>
      </div>
    </Sheet>
  );
}

/**
 * #1194: Cobrar with dishes nobody sent: "Enviar y cobrar" is the main button. #1214: Cuenta
 * asks the same way ("Enviar y ver cuenta").
 */
export function PayUnsentSheet({
  kind = 'pay',
  unsent,
  held = 0,
  heldAmount = 0,
  canDropHeld = true,
  soldOut = 0,
  onSendAndPay,
  onPay,
  onClose,
}: {
  kind?: 'pay' | 'bill';
  /** The dishes that can be sent (a sold-out one is not counted). */
  unsent: number;
  /** #2170: of `unsent`, the dishes "En espera" "Quitar y cobrar" takes off, and their amount. */
  held?: number;
  heldAmount?: number;
  /** #2170: false when a payment will not let a held dish come off: only "Enviar y cobrar". */
  canDropHeld?: boolean;
  /** #1626: the unsent dishes that ran out: they come off the bill whatever is tapped. */
  soldOut?: number;
  onSendAndPay: () => void;
  /** "Cobrar sin enviar"; #2170: with dishes "En espera", "Quitar y cobrar". */
  onPay: () => void;
  onClose: () => void;
}) {
  const T = S.pos.ticket;
  const bill = kind === 'bill';
  if (held > 0) {
    // #2170: dishes held on purpose are named with what they cost; the close never sends them,
    // so the choice is to send them now or take them off.
    const others = unsent - held;
    return (
      <Sheet onClose={onClose} title={T.heldUnsentTitle(held, formatCentavos(heldAmount))}>
        <div className="pos-item-form" data-testid={bill ? 'bill-held' : 'pay-held'}>
          {others > 0 && (
            <p className="pos-sold-out-hint" data-testid="held-others-unsent">
              {T.heldOthersUnsent(others)}
            </p>
          )}
          {soldOut > 0 && (
            <p className="pos-sold-out-hint" data-testid="sold-out-off-bill">
              {T.soldOutOffBill(soldOut)}
            </p>
          )}
          {!canDropHeld && (
            <p className="pos-sold-out-hint" data-testid="held-paid">
              {T.heldPaid}
            </p>
          )}
          <button type="button" className="btn btn-primary btn-pos" onClick={onSendAndPay}>
            {bill ? T.billUnsentSend : T.payUnsentSend}
          </button>
          {canDropHeld && (
            <button type="button" className="btn btn-outline btn-pos" onClick={onPay}>
              {bill ? T.billHeldDrop : T.payHeldDrop}
            </button>
          )}
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet
      onClose={onClose}
      title={unsent > 0 ? T.leaveUnsent(unsent) : T.soldOutUnsentTitle(soldOut)}
    >
      <div className="pos-item-form" data-testid={bill ? 'bill-unsent' : 'pay-unsent'}>
        {soldOut > 0 && (
          <p className="pos-sold-out-hint" data-testid="sold-out-off-bill">
            {T.soldOutOffBill(soldOut)}
          </p>
        )}
        {unsent > 0 ? (
          <>
            <button type="button" className="btn btn-primary btn-pos" onClick={onSendAndPay}>
              {bill ? T.billUnsentSend : T.payUnsentSend}
            </button>
            <button type="button" className="btn btn-outline btn-pos" onClick={onPay}>
              {bill ? T.billUnsentKeep : T.payUnsentKeep}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary btn-pos" onClick={onPay}>
            {bill ? T.billSoldOutDrop : T.paySoldOutDrop}
          </button>
        )}
      </div>
    </Sheet>
  );
}

/**
 * "Hay 3 platillos sin enviar" (design 5.3): asked once when the waiter leaves the order. #1626:
 * a sold-out dish is not counted (it never goes); the sheet says it apart.
 */
export function LeaveSheet({
  unsent,
  soldOut = 0,
  onSend,
  onLeave,
  onClose,
}: {
  unsent: number;
  soldOut?: number;
  onSend: () => void;
  onLeave: () => void;
  onClose: () => void;
}) {
  const T = S.pos.ticket;
  return (
    <Sheet onClose={onClose} title={T.leaveUnsent(unsent)}>
      <div className="pos-item-form" data-testid="leave-unsent">
        {soldOut > 0 && (
          <p className="pos-sold-out-hint" data-testid="sold-out-leave">
            {T.soldOutHint(soldOut)}
          </p>
        )}
        <button type="button" className="btn btn-primary btn-pos" onClick={onSend}>
          {T.leaveSend}
        </button>
        <button type="button" className="btn btn-outline btn-pos" onClick={onLeave}>
          {T.leaveKeep}
        </button>
      </div>
    </Sheet>
  );
}
