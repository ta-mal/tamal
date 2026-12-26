import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Centavos, Order } from '@tamal/api-client';
import { allStandingMovements } from '../../../local/crossHandIns';
import { staffNamesOf } from '../../../local/shiftStore';
import { localDb, useSyncState } from '../../../local/store';
import { tipPaidOutOf } from '../../../local/tipPayout';
import { localWrites } from '../../../local/writes';

export interface TipPaidOut {
  tip: Centavos;
  /** The waiter's name, or null when this tablet does not know her. */
  name: string | null;
}

/**
 * #1592 (proposed, recommended default "pagada-sin-ganar"): whether a payout already paid the tip
 * of the payment being reversed, and to whom, read from every standing movement the tablet holds
 * (`tipPaidOutOf`), so "Revertir" says so before the manager's PIN. Null while reading or when
 * none paid it.
 */
export function useTipPaidOut(order: Order | null, paymentId: string | null): TipPaidOut | null {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  // kept with the payment it was read for, so another payment's answer never shows
  const [found, setFound] = useState<{ paymentId: string; paid: TipPaidOut | null } | null>(null);
  useEffect(() => {
    if (order === null || paymentId === null) return;
    let stopped = false;
    void localDb().then(async (db) => {
      const paid = tipPaidOutOf(order, paymentId, await allStandingMovements(db));
      const names = paid === null ? null : await staffNamesOf(db);
      if (stopped) return;
      setFound({
        paymentId,
        paid: paid === null ? null : { tip: paid.tip, name: names?.get(paid.staffId) ?? null },
      });
    });
    return () => {
      stopped = true;
    };
  }, [order, paymentId, changes, writes]);
  return found !== null && found.paymentId === paymentId ? found.paid : null;
}
