import { S } from '../../../strings';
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
  onSendAndPay,
  onPay,
  onClose,
}: {
  kind?: 'pay' | 'bill';
  unsent: number;
  onSendAndPay: () => void;
  onPay: () => void;
  onClose: () => void;
}) {
  const T = S.pos.ticket;
  return (
    <Sheet onClose={onClose} title={T.leaveUnsent(unsent)}>
      <div className="pos-item-form" data-testid={kind === 'bill' ? 'bill-unsent' : 'pay-unsent'}>
        <button type="button" className="btn btn-primary btn-pos" onClick={onSendAndPay}>
          {kind === 'bill' ? T.billUnsentSend : T.payUnsentSend}
        </button>
        <button type="button" className="btn btn-outline btn-pos" onClick={onPay}>
          {kind === 'bill' ? T.billUnsentKeep : T.payUnsentKeep}
        </button>
      </div>
    </Sheet>
  );
}

/** "Hay 3 platillos sin enviar" (design 5.3): asked once when the waiter leaves the order. */
export function LeaveSheet({
  unsent,
  onSend,
  onLeave,
  onClose,
}: {
  unsent: number;
  onSend: () => void;
  onLeave: () => void;
  onClose: () => void;
}) {
  const T = S.pos.ticket;
  return (
    <Sheet onClose={onClose} title={T.leaveUnsent(unsent)}>
      <div className="pos-item-form" data-testid="leave-unsent">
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
