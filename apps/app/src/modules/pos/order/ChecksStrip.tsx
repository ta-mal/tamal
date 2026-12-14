import type { Order } from '@tamal/api-client';
import { formatCentavos, S } from '../../../strings';

const T = S.pos.split;

interface Props {
  order: Order;
  /** Prints one check on its own. */
  onPrint: (checkId: string, seq: number) => void;
  /** Opens the split sheet. */
  onSplit: () => void;
  busy: boolean;
}

/**
 * The checks of a split table (#172), each with what it adds up to, whether it is paid and its
 * own "Imprimir"; with "Dividir cuenta" before the split. The amounts are the checks' own totals.
 */
export function ChecksStrip({ order, onPrint, onSplit, busy }: Props) {
  const checks = order.checks.filter((c) => c.in_split !== false).sort((a, b) => a.seq - b.seq);
  const split = checks.length > 1;
  return (
    <section className="pos-payments pos-checks" aria-label={T.list}>
      {split && (
        <>
          <b>{T.list}</b>
          <ul>
            {checks.map((check) => (
              <li key={check.id} data-paid={check.status === 'paid'}>
                <span>
                  {check.equal_part
                    ? T.partOf(check.equal_part.part, check.equal_part.parts)
                    : T.checkOf(check.seq, checks.length)}
                  {' · '}
                  {formatCentavos(check.totals.total)}
                  {' · '}
                  {check.status === 'paid' ? T.paid : T.open}
                </span>
                {check.status !== 'paid' && check.totals.total > 0 && (
                  <button
                    type="button"
                    className="btn btn-outline btn-pos"
                    disabled={busy}
                    onClick={() => {
                      onPrint(check.id, check.seq);
                    }}
                  >
                    {T.print}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="btn btn-outline btn-pos pos-split-open" onClick={onSplit}>
        {split ? T.change : T.button}
      </button>
    </section>
  );
}
