import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { priceNotices } from '../../../local/priceNotices';
import { S } from '../../../strings';

/** How long the notice stays up: like the join notice, long enough to read twice. */
const SHOWN_MS = 9000;

/**
 * TM-2129 (proposed, recommended default, waiter loop r123): the order on screen says, once,
 * which dishes changed price while lines of them were unsent ("Cerveza Corona ahora cuesta
 * $55.00. Se actualizaron 2 líneas sin enviar."). No tap: the new total is already on the order.
 * A change made while the order was not on screen is said when it opens.
 */
export function usePriceNotice(orderId: string | null): string | null {
  const version = useSyncExternalStore(priceNotices.subscribe, priceNotices.getVersion);
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    if (orderId === null) return;
    const changes = priceNotices.take(orderId);
    if (changes.length === 0) return;
    setText(changes.map((c) => S.pos.ticket.priceUpdated(c.name, c.price, c.lines)).join(' '));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setText(null);
    }, SHOWN_MS);
  }, [orderId, version]);
  return text;
}

export function PriceNotice({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="pos-join-note" role="status" data-testid="price-notice">
      {text}
    </p>
  );
}
