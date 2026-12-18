import { useEffect } from 'react';
import { S } from '../../strings';
import type { OrderTarget, SentReroute } from './useOrderActions';

/** How long "Volver a la mesa" stays offered (design 5.3). */
export const SENT_TOAST_MS = 5_000;

export interface SentNotice {
  /** The order that was sent, to go back to. */
  target: OrderTarget;
  text: string;
}

/**
 * What the toast says: "Mesa 7: enviado a Cocina y Barra"; a ticket that came out at another
 * printer says where to pick it up instead: "Mesa 7: la comanda de Cocina salió en Impresora
 * Barra" (#1070), after the "enviado a" part when other stations went to their own printer.
 */
export function sentText(
  title: string,
  stations: readonly string[],
  rerouted: readonly SentReroute[],
): string {
  const moved = new Set(rerouted.map((r) => r.station));
  const own = stations.filter((name) => !moved.has(name));
  const list =
    own.length > 1 ? `${own.slice(0, -1).join(', ')} y ${own.at(-1) ?? ''}` : (own[0] ?? '');
  const [first, ...rest] = rerouted;
  if (first === undefined) return S.pos.ticket.sentToast(title, list);
  const where = rest.map((r) => S.pos.ticket.rerouted(r.station, r.printer));
  if (own.length === 0) {
    return [S.pos.ticket.sentToastRerouted(title, first.station, first.printer), ...where].join(
      '. ',
    );
  }
  return [
    S.pos.ticket.sentToast(title, list),
    S.pos.ticket.rerouted(first.station, first.printer).replace(/\.$/, ''),
    ...where,
  ].join('. ');
}

/** "Mesa 7: enviado a Cocina y Barra" with a way back to the table, for 5 seconds. */
export function SentToast({
  notice,
  onBack,
  onGone,
}: {
  notice: SentNotice | null;
  onBack: (target: OrderTarget) => void;
  onGone: () => void;
}) {
  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(onGone, SENT_TOAST_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice, onGone]);

  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div className="pos-toasts is-sent" role="status" data-testid="sent-toast">
      {notice !== null && (
        <p className="pos-toast">
          {notice.text}
          <button
            type="button"
            className="pos-toast-action"
            onClick={() => {
              onBack(notice.target);
            }}
          >
            {S.pos.ticket.backToTable}
          </button>
        </p>
      )}
    </div>
  );
}
