import { useSyncExternalStore } from 'react';
import { refusals } from '../../../local/availability';
import { S } from '../../../strings';

/**
 * TM-2289: what went wrong with a mark made from Alertas, as Cocina says it: a failed write (the
 * parent's own `problem`) or the server's refusal of a mark pushed earlier (`refusals`, which also
 * holds one from before this screen opened). "Entendido" clears it.
 */
export function SoldOutProblem({
  problem,
  onDismiss,
}: {
  problem: string | null;
  onDismiss?: () => void;
}) {
  const refusal = useSyncExternalStore(refusals.subscribe, refusals.get, refusals.get);
  const text = problem ?? refusal;
  if (text === null) return null;
  return (
    <p className="notice notice-error" role="alert" data-testid="alert-out-problem">
      <span>{text}</span>
      <button
        type="button"
        className="pos-chip"
        onClick={() => {
          refusals.say(null);
          onDismiss?.();
        }}
      >
        {S.pos.menu.mark.refusedOk}
      </button>
    </p>
  );
}
