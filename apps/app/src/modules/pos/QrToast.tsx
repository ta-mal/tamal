import { useEffect, useRef, useState } from 'react';
import { newQrPayments } from '../../local/qrPay';
import { useLocalFloor } from '../../local/store';
import { S } from '../../strings';
import { openOrdersOf } from './floor/floor';

const SHOWN_MS = 8_000;

/**
 * "Mesa 4 pagó por QR" (#880): said once for each QR payment that arrives while the tablet is
 * on the floor or on an order. What was already there when the screen opened is not announced.
 */
export function QrToast() {
  const { floor } = useLocalFloor();
  const seen = useRef(new Set<string>());
  const looked = useRef(false);
  const [toasts, setToasts] = useState<{ id: string; text: string }[]>([]);

  useEffect(() => {
    if (floor === null) return;
    const found = newQrPayments(openOrdersOf(floor), seen.current, looked.current);
    looked.current = true;
    if (found.length === 0) return;
    setToasts((before) => [
      ...before,
      ...found.map((f) => ({ id: f.paymentId, text: S.pos.qr.toast(f.tableLabel) })),
    ]);
    const ids = new Set(found.map((f) => f.paymentId));
    window.setTimeout(() => {
      setToasts((before) => before.filter((t) => !ids.has(t.id)));
    }, SHOWN_MS);
  }, [floor]);

  // The live region is mounted empty and stays: a screen reader announces what is added to it,
  // not a region that appears with its text already inside (#908).
  return (
    <div className="pos-toasts" role="status" data-testid="qr-toast">
      {toasts.map((t) => (
        <p key={t.id} className="pos-toast">
          {t.text}
        </p>
      ))}
    </div>
  );
}
