import type { Order } from '@tamal/api-client';
import { formatLineQty } from '@tamal/tickets';
import { useMemo, useState } from 'react';
import { PosError } from '../../../local/orderDocs';
import {
  currentPlacement,
  currentShares,
  MAX_CHECKS,
  openingChoices,
  placeDishes,
  placeShares,
  seatSplit,
  splitByItem,
  splitBySeat,
  splitEqual,
  splitLocked,
} from '../../../local/splitDocs';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { messageOf } from '../useOrderActions';
import { type OriginSplit, type Origins, originSplit } from '../../../local/lineOrigins';
import { counts } from './lines';
import {
  byOriginOrder,
  dishOriginText,
  holdsOriginShares,
  originChipNote,
  picksByOrigin,
} from './origins';

const T = S.pos.split;

type Mode = 'equal' | 'by_item';

const QUICK_PARTS = [2, 3, 4, 5, 6] as const;

interface Props {
  order: Order;
  weightItems?: ReadonlySet<string> | undefined;
  /** #1201: the location turned seats on: "Por asiento" shows when two or more are in use. */
  seatsEnabled?: boolean | undefined;
  /** Saves the split; rejects with the refusal. */
  onEqual: (parts: number) => Promise<void>;
  /** #1618: `shares` gives a dish the two or more check numbers that share it. */
  onByItem: (
    count: number,
    placement: Record<string, number>,
    shares: Record<string, number[]>,
  ) => Promise<void>;
  /** #1289: one check per seat, the dishes with no seat shared evenly. */
  onBySeat: () => Promise<void>;
  /** #1621: where each dish came from after a join; null or absent: no "Por mesa de origen". */
  origins?: Origins | null | undefined;
  /** #1621: one check per table the dishes came from, what came after the join shared. */
  onByOrigin?: ((split: OriginSplit) => Promise<void>) | undefined;
  onSingle: () => Promise<void>;
  onClose: () => void;
}

function refusalText(error: unknown): string {
  return (error instanceof PosError ? T.refusals[error.code] : undefined) ?? messageOf(error);
}

/**
 * Splitting the bill (#172). Two ways, like every POS: the total in N equal parts (the first
 * parts take the extra centavos), or each dish on the check of whoever ate it. The amounts shown
 * are the ones the saved order will carry: the same pure function runs here and on save, and the
 * money is `@tamal/money`'s. Once a payment exists nothing here can change.
 */
export function SplitSheet({
  order,
  weightItems,
  seatsEnabled,
  onEqual,
  onByItem,
  onBySeat,
  origins = null,
  onByOrigin,
  onSingle,
  onClose,
}: Props) {
  const locked = splitLocked(order);
  // #1621 "Por mesa de origen": one check per table the dishes came from (1 tap).
  const byOrigin =
    origins === null || onByOrigin === undefined || locked
      ? null
      : originSplit(order, new Map(), origins);
  // #1201 "Por asiento": one check per seat in use (design 5.5, 1 tap).
  const bySeat = seatsEnabled === true && !locked ? seatSplit(order) : null;
  const bySeatSaved = useMemo(() => {
    if (bySeat === null || order.split_mode !== 'by_seat' || order.checks.length !== bySeat.count) {
      return false;
    }
    const now = currentPlacement(order);
    return Object.entries(bySeat.placement).every(([line, seq]) => now[line] === seq);
  }, [order, bySeat]);
  // #1621: after a join the rows go by the table they came from (its own first), shared last.
  const lines = useMemo(
    () => byOriginOrder((order.lines ?? []).filter(counts), origins),
    [order.lines, origins],
  );
  // A split by seat is a split by dish whose dishes sit where the order holds them (#1289).
  const byDish = order.split_mode === 'by_item' || order.split_mode === 'by_seat';
  const [mode, setMode] = useState<Mode>(byDish ? 'by_item' : 'equal');
  const [parts, setParts] = useState(
    order.split_mode === 'equal' ? Math.max(2, order.checks.length) : 2,
  );
  const [count, setCount] = useState(byDish ? Math.max(2, order.checks.length) : 2);
  // What the person chose. A dish with no choice (it arrived or changed after the sheet opened)
  // stays where the order holds it, else on check 1 (`placeDishes`).
  const [picked, setPlacement] = useState<Record<string, number>>(() => openingChoices());
  // #1618: the rows in "Compartir" and the checks lit on each; a dish shared by two or more is
  // saved shared, its own check the first of them.
  const [sharing, setSharing] = useState<Record<string, number[] | null>>({});
  const shareRows = useMemo(() => placeShares(order, sharing, count), [order, sharing, count]);
  const shares = useMemo(
    () => Object.fromEntries(Object.entries(shareRows).filter(([, seqs]) => seqs.length > 1)),
    [shareRows],
  );
  const placement = useMemo(() => {
    const placed = placeDishes(order, picked, count);
    for (const [line, seqs] of Object.entries(shareRows)) placed[line] = seqs[0] ?? 1;
    return placed;
  }, [order, picked, count, shareRows]);
  const waitingShare = Object.values(shareRows).some((seqs) => seqs.length < 2);
  // The quick numbers (design 5.5); "Otro" opens the stepper for 7 and up, and a split already
  // saved with more than 6 parts opens on it.
  const [other, setOther] = useState(order.split_mode === 'equal' && order.checks.length > 6);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // #1289: a saved split by seat, shown by dish and left untouched, stays a split by seat: its
  // preview is the saved check totals (the shared dishes divided), and "Dividir" saves it again
  // as it is, never as a split by dish that would put every shared dish on one check.
  const keepsSeats = useMemo(() => {
    if (order.split_mode !== 'by_seat' || mode !== 'by_item') return false;
    if (Object.keys(shareRows).length > 0) return false; // #1618: a shared dish is a split by dish
    const seats = seatSplit(order);
    if (seats?.count !== count) return false;
    const now = currentPlacement(order);
    // The rows must show what the saved split bills: every dish with a seat on its seat's check.
    return (
      Object.entries(placement).every(([line, seq]) => now[line] === seq) &&
      Object.entries(seats.placement).every(([line, seq]) => placement[line] === seq)
    );
  }, [order, mode, count, placement, shareRows]);

  // #1618: "Por asiento" is lit only while the sheet still shows that split; once the person
  // switches mode or moves a dish, the mode chip they chose is the lit one.
  const bySeatShown = bySeatSaved && keepsSeats;

  // #1621: the sheet's dishes sit by table as "Por mesa de origen" puts them: its checks are named
  // "Mesa 1", "Mesa 2" in the preview (#1641: a shared dish belongs to no table's check).
  const byOriginPicked =
    byOrigin !== null &&
    mode === 'by_item' &&
    count === byOrigin.count &&
    picksByOrigin(byOrigin, placement, shareRows);

  // #1621: "Por mesa de origen" is lit while the saved split and the sheet both hold it.
  const byOriginShown = useMemo(() => {
    if (byOrigin === null || order.split_mode !== 'by_item' || mode !== 'by_item') return false;
    const inSplit = order.checks.filter((check) => check.in_split !== false).length;
    if (inSplit !== byOrigin.count || count !== byOrigin.count) return false;
    const now = currentPlacement(order);
    if (
      !Object.entries(byOrigin.placement).every(
        ([line, seq]) => now[line] === seq && placement[line] === seq,
      )
    ) {
      return false;
    }
    // #1625: what came after the join is shared by every check, saved and in the sheet. #1618:
    // any other share (saved, or being picked in the sheet) is not the split by table: a tap on
    // the chip splits by table again instead of closing the sheet.
    return (
      holdsOriginShares(currentShares(order), byOrigin) && holdsOriginShares(shareRows, byOrigin)
    );
  }, [order, byOrigin, mode, count, placement, shareRows]);

  // What the order would look like: the check totals, or the refusal that stops it.
  const preview = useMemo(() => {
    const actor = { by: order.opened_by, deviceId: order.device_id, now: Date.now() };
    try {
      const result = keepsSeats
        ? splitBySeat(order, actor)
        : mode === 'equal'
          ? splitEqual(order, parts, actor)
          : splitByItem(
              order,
              count,
              new Map(Object.entries(placement)),
              actor,
              new Map(Object.entries(shares)),
            );
      return { totals: [...result.checks].sort((a, b) => a.seq - b.seq), problem: null };
    } catch (error) {
      return { totals: [], problem: error };
    }
  }, [order, mode, parts, count, placement, shares, keepsSeats]);

  const problem =
    mode === 'by_item' && waitingShare
      ? T.shareOne
      : preview.problem instanceof PosError && preview.problem.code === 'empty_check'
        ? T.emptyCheck(Number(/check (\d+)/.exec(preview.problem.message)?.[1] ?? 0))
        : preview.problem === null
          ? null
          : refusalText(preview.problem);

  // Equal parts with the quick numbers showing: a tap on a number is the whole split.
  const quickParts = mode === 'equal' && !other;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFailure(null);
    try {
      await action();
      onClose();
    } catch (error) {
      setFailure(refusalText(error));
      setBusy(false);
    }
  }

  const stepper = (value: number, set: (n: number) => void) => (
    <div className="pos-split-step">
      <button
        type="button"
        className="pos-chip"
        aria-label={T.fewer}
        disabled={busy || value <= 2}
        onClick={() => {
          set(value - 1);
        }}
      >
        −
      </button>
      <output aria-live="polite">{value}</output>
      <button
        type="button"
        className="pos-chip"
        aria-label={T.more}
        disabled={busy || value >= MAX_CHECKS}
        onClick={() => {
          set(value + 1);
        }}
      >
        +
      </button>
    </div>
  );

  return (
    <Sheet
      title={T.title}
      subtitle={T.subtitle}
      onClose={onClose}
      footer={
        locked || (quickParts && order.checks.length <= 1) ? undefined : (
          <>
            {order.checks.length > 1 && (
              <button
                type="button"
                className="btn btn-outline btn-pos"
                disabled={busy}
                onClick={() => {
                  void run(onSingle);
                }}
              >
                {T.single}
              </button>
            )}
            {!quickParts && (
              <button
                type="button"
                className="btn btn-primary btn-pos pos-submit"
                aria-disabled={busy || problem !== null}
                onClick={() => {
                  if (busy || problem !== null) return;
                  void run(() =>
                    keepsSeats
                      ? onBySeat()
                      : mode === 'equal'
                        ? onEqual(parts)
                        : onByItem(count, placement, shares),
                  );
                }}
              >
                <span>{busy ? T.saving : T.confirm}</span>
              </button>
            )}
          </>
        )
      }
    >
      <div className="pos-item-form pos-split">
        {locked ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.locked}</span>
          </p>
        ) : (
          <>
            {byOrigin !== null && onByOrigin !== undefined && (
              <div className="pos-group">
                <button
                  type="button"
                  className="pos-chip pos-split-seat"
                  aria-pressed={byOriginShown}
                  disabled={busy}
                  onClick={() => {
                    if (byOriginShown) {
                      onClose();
                    } else {
                      void run(() => onByOrigin(byOrigin));
                    }
                  }}
                >
                  {T.byOrigin}
                  <small>{originChipNote(byOrigin)}</small>
                </button>
              </div>
            )}
            {bySeat !== null && (
              <div className="pos-group">
                <button
                  type="button"
                  className="pos-chip pos-split-seat"
                  aria-pressed={bySeatShown}
                  disabled={busy}
                  onClick={() => {
                    if (bySeatShown) {
                      onClose();
                    } else {
                      void run(onBySeat);
                    }
                  }}
                >
                  {T.bySeat}
                  <small>
                    {bySeat.shared.length === 0
                      ? T.bySeatCount(bySeat.count)
                      : T.bySeatShared(bySeat.count)}
                  </small>
                </button>
              </div>
            )}
            <div className="pos-group" role="radiogroup" aria-label={T.mode}>
              <div className="pos-quick">
                {(
                  [
                    ['equal', T.equal],
                    ['by_item', T.byItem],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={mode === value}
                    className="pos-chip"
                    disabled={busy}
                    onClick={() => {
                      setMode(value);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {mode === 'equal' ? (
              <div className="pos-group">
                <span className="pos-label">{T.parts}</span>
                {quickParts ? (
                  <div className="pos-quick" role="group" aria-label={T.parts}>
                    {QUICK_PARTS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-label={T.partsChip(n)}
                        aria-pressed={order.split_mode === 'equal' && order.checks.length === n}
                        className="pos-chip"
                        disabled={busy || problem !== null}
                        onClick={() => {
                          if (order.split_mode === 'equal' && order.checks.length === n) {
                            onClose();
                            return;
                          }
                          setParts(n);
                          void run(() => onEqual(n));
                        }}
                      >
                        {T.partsChipText(n)}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="pos-chip"
                      disabled={busy}
                      onClick={() => {
                        setParts(7);
                        setOther(true);
                      }}
                    >
                      {T.other}
                    </button>
                  </div>
                ) : (
                  stepper(parts, setParts)
                )}
              </div>
            ) : (
              <>
                <div className="pos-group">
                  <span className="pos-label">{T.list}</span>
                  {/* A dish on a check that no longer exists shows on check 1 (`placeDishes`). */}
                  {stepper(count, setCount)}
                </div>
                <ul className="pos-split-lines">
                  {lines.map((line) => {
                    const shared = shareRows[line.id];
                    const seqs = Array.from({ length: count }, (_, index) => index + 1);
                    const origin = dishOriginText(origins, line.id);
                    return (
                      <li key={line.id}>
                        <span className="pos-split-dish">
                          <span>
                            {formatLineQty(line, weightItems)} {S.pos.ticket.times} {line.name}
                          </span>
                          {/* #2019: three "1 × Coca-Cola" rows are three guests: say whose. */}
                          {line.seat != null && (
                            <small className="pos-split-origin" data-testid="split-dish-seat">
                              {S.pos.item.seatN(line.seat)}
                            </small>
                          )}
                          {origin !== null && (
                            <small className="pos-split-origin" data-testid="split-origin">
                              {origin}
                            </small>
                          )}
                          {shared !== undefined && shared.length > 1 && (
                            <small className="pos-split-shared">{T.sharedIn(shared.length)}</small>
                          )}
                        </span>
                        <div className="pos-split-pick">
                          {shared === undefined ? (
                            <div
                              className="pos-quick"
                              role="radiogroup"
                              aria-label={T.pickCheck(line.name)}
                            >
                              {seqs.map((seq) => (
                                <button
                                  key={seq}
                                  type="button"
                                  role="radio"
                                  aria-checked={placement[line.id] === seq}
                                  aria-label={S.pos.pay.checkName(seq)}
                                  className="pos-chip"
                                  disabled={busy}
                                  onClick={() => {
                                    setPlacement((now) => ({ ...now, [line.id]: seq }));
                                  }}
                                >
                                  {seq}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <div
                              className="pos-quick"
                              role="group"
                              aria-label={T.shareChecks(line.name)}
                            >
                              {seqs.map((seq) => (
                                <button
                                  key={seq}
                                  type="button"
                                  aria-pressed={shared.includes(seq)}
                                  aria-label={S.pos.pay.checkName(seq)}
                                  className="pos-chip"
                                  disabled={busy}
                                  onClick={() => {
                                    // A tap adds or takes off a check; the last one stays.
                                    const next = shared.includes(seq)
                                      ? shared.filter((x) => x !== seq)
                                      : [...shared, seq];
                                    if (next.length === 0) return;
                                    setSharing((now) => ({ ...now, [line.id]: next }));
                                  }}
                                >
                                  {seq}
                                </button>
                              ))}
                            </div>
                          )}
                          <button
                            type="button"
                            className="pos-chip pos-split-share"
                            aria-pressed={shared !== undefined}
                            aria-label={T.shareDish(line.name)}
                            disabled={busy}
                            onClick={() => {
                              if (shared === undefined) {
                                // Its check stays lit; the next tap picks who shares it.
                                setSharing((now) => ({
                                  ...now,
                                  [line.id]: [placement[line.id] ?? 1],
                                }));
                              } else {
                                // Back to one check: the first of those that shared it.
                                setPlacement((now) => ({ ...now, [line.id]: shared[0] ?? 1 }));
                                setSharing((now) => ({ ...now, [line.id]: null }));
                              }
                            }}
                          >
                            {T.share}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {!quickParts && (
              <ol className="pos-split-preview" aria-label={T.list}>
                {preview.totals.map((check) => (
                  <li key={check.id}>
                    <span>
                      {check.equal_part
                        ? T.partOf(check.equal_part.part, check.equal_part.parts)
                        : byOriginPicked
                          ? T.originName(byOrigin.names[check.seq - 1]?.label ?? null)
                          : S.pos.pay.checkName(check.seq)}
                    </span>
                    <b>{formatCentavos(check.totals.total)}</b>
                  </li>
                ))}
              </ol>
            )}
            {(problem ?? failure) !== null && (
              <p className="pos-ticket-error" role="alert">
                <span>{problem ?? failure}</span>
              </p>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
