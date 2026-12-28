import type { Station } from '@tamal/api-client';
import { useEffect, useMemo } from 'react';
import { kitchenPaceOf, lateAsk } from '../../../local/kitchenPace';
import { onServerClock } from '../../../local/serverClock';
import { useKitchenOrders } from '../../../local/useKitchen';
import { S } from '../../../strings';
import { Said } from './TableTile';

/**
 * #1915 (proposed, recommended default, waiter loop r72): the first chip of the manager's strip,
 * "Cocina: 3 atrasadas · prom. 14 min", red while any open ticket is late. One tap opens Cocina on
 * the late tickets. The caller decides who sees it (`pos.void`, as the waiter chips) and passes
 * the clock; with no kitchen station or nothing read yet there is nothing to draw.
 */
export function KitchenPaceChip({
  stations,
  now,
  onOpen,
}: {
  stations: readonly Station[];
  now: number;
  onOpen: (() => void) | undefined;
}) {
  const { orders, kitchen, weightItems } = useKitchenOrders();
  // Back on Mesas: a request Cocina never took (no way to open it) is forgotten.
  useEffect(() => {
    lateAsk.take();
  }, []);
  const pace = useMemo(
    () =>
      orders === null
        ? null
        : kitchenPaceOf(orders, stations, now, kitchen, weightItems, onServerClock(now)),
    [orders, stations, now, kitchen, weightItems],
  );
  if (pace === null || !stations.some((station) => station.kind === 'kitchen')) return null;
  return (
    <button
      type="button"
      className={`pos-chip pos-waiter-chip pos-kitchen-chip${pace.late > 0 ? ' is-late' : ''}`}
      data-testid="kitchen-pace-chip"
      onClick={() => {
        if (onOpen === undefined) return;
        if (pace.late > 0) lateAsk.ask();
        onOpen();
      }}
    >
      <Said
        seen={S.pos.floor.kitchenPace(pace.late, pace.averageMin)}
        spoken={S.pos.floor.kitchenPaceSpoken(pace.late, pace.averageMin)}
      />
    </button>
  );
}
