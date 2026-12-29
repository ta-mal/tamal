import type { Check, Order } from '@tamal/api-client';
import type { Origins } from '../../../local/lineOrigins';
import { formatCentavos, S } from '../../../strings';
import { originCheckName } from '../order/origins';
import { seatCheckName } from '../order/seatChecks';
import { joinable, joinPreview } from './join';

const T = S.pos.pay;
const ERRORS: Readonly<Record<string, string>> = S.pos.errors;

interface CheckChipsProps {
  order: Order;
  origins: Origins | null;
  /** The checks Cobrar charges (`payableChecks`), two or more. */
  checks: readonly Check[];
  current: string;
  onPick: (check: Check) => void;
  /** #1695: the checks picked to join; null while the row picks the one check to charge. */
  joining: ReadonlySet<string> | null;
  onJoining: (next: ReadonlySet<string> | null) => void;
  busy: boolean;
  onJoin: (checkIds: readonly string[]) => void;
}

/**
 * As the strip names it (`ChecksStrip`): a seat's or a table's name first, then, #1859 (waiter
 * loop r59), an equal part as "Parte 1 de 3", else "Cuenta 2".
 */
function nameOf(order: Order, origins: Origins | null, check: Check): string {
  if (check.in_split === false) return T.previousCheck;
  const named = seatCheckName(order, check) ?? originCheckName(order, origins, check);
  if (named !== null) return named;
  return check.equal_part != null
    ? S.pos.split.partOf(check.equal_part.part, check.equal_part.parts)
    : T.checkName(check.seq);
}

/**
 * The "Cuenta" row of Cobrar: one chip per check, a tap charges that check. #1695 (proposed,
 * recommended default, waiter loop r26) "Juntar cuentas" / "Juntar asientos": a tap turns the row
 * into a pick of several, every check that may join already picked (all the guests left, the
 * usual case), so "Dividir entre 4" is the next tap; a tap on a chip leaves it out or puts it back.
 * A check with a payment standing cannot be picked: what it paid stays as it is.
 */
// TODO: #1705 the same join from "Dividir cuenta", before anyone pays.
export function CheckChips({
  order,
  origins,
  checks,
  current,
  onPick,
  joining,
  onJoining,
  busy,
  onJoin,
}: CheckChipsProps) {
  const candidates = joinable(order, checks);
  const free = new Set(candidates.map((check) => check.id));
  const seats = checks.every((check) => seatCheckName(order, check) !== null);
  const picked = joining === null ? [] : checks.filter((check) => joining.has(check.id));
  const preview =
    picked.length >= 2
      ? joinPreview(
          order,
          picked.map((check) => check.id),
        )
      : null;
  const ready = preview !== null && preview.refused === null;
  return (
    <div className="pos-group pos-pay-checks pos-pay-lean" role="group" aria-label={T.check}>
      <div className="pos-label">
        <span>{T.check}</span>
        {joining !== null && <em>{T.joinHint}</em>}
      </div>
      <div className="pos-quick">
        {checks.map((each) => (
          <button
            key={each.id}
            type="button"
            className="pos-chip"
            aria-pressed={joining === null ? each.id === current : joining.has(each.id)}
            disabled={joining !== null && !free.has(each.id)}
            onClick={() => {
              if (joining === null) {
                onPick(each);
                return;
              }
              const next = new Set(joining);
              if (next.has(each.id)) next.delete(each.id);
              else next.add(each.id);
              onJoining(next);
            }}
          >
            {nameOf(order, origins, each)}
            <small>{formatCentavos(each.totals.due)}</small>
          </button>
        ))}
        {joining === null && candidates.length >= 2 && (
          <button
            type="button"
            className="pos-chip pos-join"
            onClick={() => {
              onJoining(free);
            }}
          >
            {seats ? T.joinSeats : T.join}
          </button>
        )}
      </div>
      {joining !== null && (
        <div className="pos-join-row">
          {free.size < checks.length && <p className="pos-join-note">{T.joinPaidOut}</p>}
          {preview?.refused != null && (
            <p className="pos-join-note" role="status">
              {ERRORS[preview.refused] ?? S.pos.errors.unknown}
            </p>
          )}
          {ready && !preview.even && (
            <p className="pos-join-note" role="status">
              {T.joinUneven(preview.dues.map((due) => formatCentavos(due)).join(' · '))}
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary btn-pos"
            aria-disabled={!ready || busy}
            onClick={() => {
              if (!ready || busy) return;
              onJoin(picked.map((check) => check.id));
            }}
          >
            {ready && preview.even
              ? T.joinConfirm(picked.length, formatCentavos(Math.max(...preview.dues)))
              : T.joinUnevenConfirm(Math.max(picked.length, 2))}
          </button>
          <button
            type="button"
            className="btn btn-outline btn-pos"
            onClick={() => {
              onJoining(null);
            }}
          >
            {T.joinCancel}
          </button>
        </div>
      )}
    </div>
  );
}
