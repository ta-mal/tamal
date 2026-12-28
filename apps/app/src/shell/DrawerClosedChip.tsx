import { S } from '../strings';

/**
 * #1954 (proposed, recommended default "caja-cerrada", waiter loop r83): beside "Con internet"
 * and "Al día", who may open a shift reads that this tablet's drawer is not open. One tap goes
 * to Caja with "Fondo de caja" ready. Not shown on Caja itself, which says it in full.
 */
export function DrawerClosedChip({ shown, onOpen }: { shown: boolean; onOpen: () => void }) {
  if (!shown) return null;
  return (
    <button
      type="button"
      className="chip chip-warn chip-button drawer-closed"
      data-testid="drawer-closed"
      onClick={onOpen}
    >
      {S.home.drawerClosed}
    </button>
  );
}
