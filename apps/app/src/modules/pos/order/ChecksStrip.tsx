import type { ReactNode } from 'react';
import type { Check, Order } from '@tamal/api-client';
import { canPick, checkPickable, newDishCheck } from '../../../local/activeCheck';
import { leftoverChecks, netDues } from '../../../local/leftoverChecks';
import { CENTER_PICK } from '../../../local/orderDocs';
import { centerChecks } from '../../../local/regroup';
import { splitFixed } from '../../../local/splitDocs';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import type { Origins } from '../../../local/lineOrigins';
import { originCheckName } from './origins';
import { seatCheckName } from './seatChecks';
import { useScrollStop } from './useScrollStop';
import './activeCheck.css';

const T = S.pos.split;

interface Props {
  order: Order;
  /** Prints one check on its own. */
  onPrint: (checkId: string, seq: number) => void;
  /** Opens the split sheet. */
  onSplit: () => void;
  busy: boolean;
  /** #1621: after a join, a check of one table's dishes reads "Mesa 2". */
  origins?: Origins | null;
  /**
   * #1737: the check the waiter tapped to order for (null: none yet, the first open one is lit).
   * #2018: `CENTER_PICK` lights "Al centro".
   */
  current?: string | null;
  /** #1737: a tap on a check of a split by dish makes it the current one. Left out: no tap. */
  onPick?: (checkId: string) => void;
}

/**
 * The room the strip takes, kept while the order has no dish (#895). The strip appears with the
 * first dish; if the room came only then, the menu would drop under the finger of a second tap
 * made right after the first. Empty to the eye and to a screen reader.
 */
export function ChecksStripSpace() {
  return (
    <div className="pos-payments pos-checks pos-checks-space" aria-hidden="true" inert>
      <button type="button" tabIndex={-1} className="btn btn-outline btn-pos pos-split-open">
        {T.button}
      </button>
    </div>
  );
}

/**
 * What an open check says it is: "Por cobrar", with the amount still owed when a payment on
 * another check covers part of it (#1058), or "Cubierta" when that covers all of it.
 */
function stillOwed(check: Check, net: Map<string, number>): string {
  const owed = net.get(check.id) ?? check.totals.due;
  if (owed === check.totals.due) return T.open;
  return owed > 0 ? T.owed(formatCentavos(owed)) : T.covered;
}

/**
 * The checks of a split table (#172), each with what it adds up to, whether it is paid and its
 * own "Imprimir"; with "Dividir cuenta" before the split. The amounts are the checks' own totals;
 what is still owed comes after the credit of a dropped check (#1058).
 */
export function isSplit(order: Order): boolean {
  const checks = order.checks.filter((c) => c.in_split !== false);
  return checks.length > 1 || leftoverChecks(order).length > 0;
}

/**
 * "Parte 1 de 3", with " de 3" in a span of its own: a phone's strip draws "Parte 1" (three parts
 * and their Imprimir fit one row) and keeps the rest for a screen reader (#1260).
 */
function CheckName({
  text,
  of,
  word = null,
}: {
  text: string;
  of: number | null;
  /** TM-2333: the word before the number ("Cuenta"), in a span of its own: a narrow strip draws the number alone. */
  word?: string | null;
}) {
  const tail = of === null ? '' : ` de ${String(of)}`;
  const body = tail !== '' && text.endsWith(tail) ? text.slice(0, -tail.length) : text;
  const lead = word !== null && body.startsWith(`${word} `) ? word : null;
  return (
    <>
      {lead !== null && <span className="pos-check-word">{`${lead} `}</span>}
      {lead === null ? body : body.slice(lead.length + 1)}
      {body !== text && <span className="pos-check-of">{tail}</span>}
    </>
  );
}

/**
 * #1737: a check's name and amount. After a split by dish it is a button: the tap makes the check
 * the current one, and the current one is lit (`aria-pressed`, filled like a chosen chip), so a
 * dish never goes to a check the waiter did not see chosen.
 */
function CheckText({
  pick,
  children,
}: {
  pick: { lit: boolean; onPick: () => void } | null;
  children: ReactNode;
}) {
  if (pick === null) return <span className="pos-check-text">{children}</span>;
  return (
    <button
      type="button"
      className="pos-check-text pos-check-pick"
      aria-pressed={pick.lit}
      onClick={pick.onPick}
    >
      {children}
    </button>
  );
}

/** What the button that opens the split sheet says: Dividir, Cambiar or Ver división. */
export function splitWords(order: Order): string {
  // #2018: after a cobro the split may still change ("Cambiar división") unless it is fixed.
  return isSplit(order) ? (splitFixed(order) ? T.view : T.change) : T.button;
}

export function ChecksStrip({
  order,
  onPrint,
  onSplit,
  busy,
  origins = null,
  current = null,
  onPick,
}: Props) {
  // #1737: after a split by dish the checks are what the waiter orders for; the lit one is where
  // the next dish goes (`newDishCheck`: the tapped one, else the first not paid).
  const picking = onPick !== undefined && checkPickable(order);
  // #2018: "Al centro" first, when two or more checks have no cobro: the next dishes with no seat
  // are shared by them (`placeNewDish`), never put whole on one.
  const centerOn = picking && centerChecks(order).length >= 2;
  const lit = picking
    ? current === CENTER_PICK && centerOn
      ? CENTER_PICK
      : newDishCheck(order, current)
    : null;
  const nameOf = (check: Check): string | null =>
    seatCheckName(order, check) ?? originCheckName(order, origins, check);
  const checks = order.checks.filter((c) => c.in_split !== false).sort((a, b) => a.seq - b.seq);
  const leftover = leftoverChecks(order);
  const split = isSplit(order);
  const net = netDues(order);
  const scroll = useScrollStop<HTMLUListElement>();
  return (
    <section className="pos-payments pos-checks" aria-label={T.list}>
      {split && (
        <>
          <b>{T.list}</b>
          {/* #2018: "Al centro" is no check, so it is not in the list of checks. */}
          {centerOn && (
            <span className="pos-check-center">
              <CheckText
                pick={{
                  lit: lit === CENTER_PICK,
                  onPick: () => {
                    onPick(CENTER_PICK);
                  },
                }}
              >
                <span className="pos-check-name" aria-label={T.centerSpoken}>
                  {T.center}
                </span>
              </CheckText>
            </span>
          )}
          <ul
            ref={scroll.ref}
            tabIndex={scroll.tabIndex}
            aria-label={scroll.tabIndex === undefined ? undefined : T.list}
          >
            {checks.map((check) => (
              <li key={check.id} data-paid={check.status === 'paid'}>
                {/* Two lines on a tablet (name above, amount and state below), so a part and its
                    Imprimir take little width and every part fits the bar (#1164). #1737: after a
                    split by dish it is a button that makes the check the current one. */}
                <CheckText
                  pick={
                    onPick !== undefined && picking && canPick(order, check.id)
                      ? {
                          lit: lit === check.id,
                          onPick: () => {
                            onPick(check.id);
                          },
                        }
                      : null
                  }
                >
                  <span className="pos-check-name">
                    <CheckName
                      text={
                        nameOf(check) ??
                        (check.equal_part
                          ? T.partOf(check.equal_part.part, check.equal_part.parts)
                          : checks.length > 1
                            ? T.checkOf(check.seq, checks.length)
                            : T.checkAlone(check.seq))
                      }
                      word={nameOf(check) === null && !check.equal_part ? T.checkWord : null}
                      of={
                        nameOf(check) !== null
                          ? null
                          : (check.equal_part?.parts ?? (checks.length > 1 ? checks.length : null))
                      }
                    />
                  </span>
                  <span className="pos-check-sep">{' · '}</span>
                  <span className="pos-check-state">
                    {formatCentavos(check.totals.total)}
                    {/* A short phone keeps only the amount of a part not paid yet (its words stay
                        for a screen reader); a paid part says "Pagado" (#1260). */}
                    {check.status === 'paid' ? (
                      ` · ${T.paid}`
                    ) : (
                      <span
                        className={
                          stillOwed(check, net) === T.open ? 'pos-check-owed' : 'pos-check-credit'
                        }
                      >
                        {` · ${stillOwed(check, net)}`}
                      </span>
                    )}
                  </span>
                </CheckText>
                {check.status !== 'paid' && check.totals.total > 0 && (
                  <button
                    type="button"
                    className="btn btn-outline btn-pos"
                    disabled={busy}
                    onClick={() => {
                      onPrint(check.id, check.seq);
                    }}
                  >
                    {/* A 1024 px tablet's strip is narrow: there the button is its icon alone. */}
                    <Icon name="receipt" />
                    <span className="pos-check-print">{T.print}</span>
                  </button>
                )}
              </li>
            ))}
            {leftover.map((check) => (
              <li key={check.id} data-leftover="true">
                <span>
                  {T.leftover(
                    check.totals.paid > 0 ? formatCentavos(check.totals.paid) : null,
                    check.totals.due > 0 ? formatCentavos(check.totals.due) : null,
                  )}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="btn btn-outline btn-pos pos-split-open" onClick={onSplit}>
        {splitWords(order)}
      </button>
    </section>
  );
}
