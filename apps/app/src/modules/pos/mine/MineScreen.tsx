import { useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import type { OpenTable } from '../../../local/myShift';
import { useLocalFloor } from '../../../local/store';
import { useMyShift } from '../../../local/useMyShift';
import { formatCentavos, S } from '../../../strings';
import { handedInLine, mineHandIn } from '../../../stringsDollars';
import { useCajaStamps } from '../cash/ShiftHead';
import { HandOverNames } from '../floor/HandOverNames';
import { HandedAwayList } from './HandedAwayList';
import { ReadyAlertSwitch } from './ReadyAlertSwitch';
import { usePosContext } from '../PosContext';
import { orderTitle } from '../orders';
import { messageOf } from '../useOrderActions';
import '../floorActions.css';
import './mine.css';

const T = S.pos.mine;

const titleOf = (table: OpenTable) =>
  orderTitle({ channel: table.channel, table_label: table.tableLabel, name: table.name });

/**
 * "Mi turno" (#1245, design 08 section 5.9): the signed-in person's own shift on one screen, one
 * tap from anywhere. Read-only (its figures cannot be edited): what I sold, my tips by method and
 * my open tables, each with "Cambiar mesero" so a waiter who leaves hands them over (2 taps per
 * table). Worked out on the tablet from its own orders, so it needs no network.
 */
export function MineScreen() {
  const pos = usePosContext();
  const { shift, failed } = useMyShift(pos?.staffId ?? '');
  const { floor } = useLocalFloor();
  const commands = useOrderCommands();
  const [handing, setHanding] = useState<OpenTable | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // TM-2100: the time of a receipt as Caja writes it (server clock, the location's time zone)
  const stampOf = useCajaStamps(shift?.dayRule ?? null);

  if (pos === null) return null;
  if (shift === null) {
    return (
      <p className="mine-note" role={failed ? 'alert' : 'status'}>
        {failed ? S.pos.floor.readFailedTitle : S.pos.floor.loading}
      </p>
    );
  }
  const others = (floor?.waiters ?? []).filter((person) => person.id !== pos.staffId);

  // #1576 (proposed, "propina-tuya"): where waiters collect, what of her money is hers: her cash
  // tips she keeps, her card tips the cashier pays at "Recibir" (or already paid), and #1632 the
  // cash tips taken at the register on her tables, in the drawer until the cashier pays them
  const collectLines = shift.collects
    ? [
        shift.cashTipsKept > 0 && (
          <p key="cash" className="mine-tip-line" data-testid="mine-cash-tips">
            {T.cashTipsKept(formatCentavos(shift.cashTipsKept))}
          </p>
        ),
        shift.cardTipsOwed > 0 && (
          <p key="owed" className="mine-tip-line" data-testid="mine-card-tips-owed">
            {T.cardTipsOwed(formatCentavos(shift.cardTipsOwed))}
          </p>
        ),
        shift.cardTipsPaid > 0 && (
          <p key="paid" className="mine-tip-line is-done" data-testid="mine-card-tips-paid">
            {T.cardTipsPaid(formatCentavos(shift.cardTipsPaid))}
          </p>
        ),
        // #1632 (proposed, "como-tarjeta"): cash tips taken at the register on her tables
        shift.drawerCashTipsOwed > 0 && (
          <p key="drawer" className="mine-tip-line" data-testid="mine-drawer-tips-owed">
            {T.drawerCashTipsOwed(formatCentavos(shift.drawerCashTipsOwed))}
          </p>
        ),
        shift.drawerCashTipsPaid > 0 && (
          <p
            key="drawer-paid"
            className="mine-tip-line is-done"
            data-testid="mine-drawer-tips-paid"
          >
            {T.drawerCashTipsPaid(formatCentavos(shift.drawerCashTipsPaid))}
          </p>
        ),
        // #1708 (proposed, "spei-caja"): transfer, voucher and "Otro" tips, paid like card tips
        shift.transferTipsOwed > 0 && (
          <p key="transfer" className="mine-tip-line" data-testid="mine-transfer-tips-owed">
            {T.transferTipsOwed(formatCentavos(shift.transferTipsOwed))}
          </p>
        ),
        shift.transferTipsPaid > 0 && (
          <p
            key="transfer-paid"
            className="mine-tip-line is-done"
            data-testid="mine-transfer-tips-paid"
          >
            {T.transferTipsPaid(formatCentavos(shift.transferTipsPaid))}
          </p>
        ),
        shift.otherTipsOwed > 0 && (
          <p key="other" className="mine-tip-line" data-testid="mine-other-tips-owed">
            {T.otherTipsOwed(formatCentavos(shift.otherTipsOwed))}
          </p>
        ),
        shift.otherTipsPaid > 0 && (
          <p key="other-paid" className="mine-tip-line is-done" data-testid="mine-other-tips-paid">
            {T.otherTipsPaid(formatCentavos(shift.otherTipsPaid))}
          </p>
        ),
      ]
    : [];
  // #1592 (proposed, "pagada-sin-ganar"): a tip paid her whose payment was refunded since, in
  // words, wherever a payout happened
  const tipLines = [
    ...collectLines,
    shift.paidReversedTips > 0 && (
      <p key="reversed" className="mine-tip-line" data-testid="mine-tips-paid-reversed">
        {T.paidReversedTips(formatCentavos(shift.paidReversedTips), shift.paidReversedFolios)}
      </p>
    ),
  ].filter(Boolean);
  // #1449, #1474: what she still holds, the open shift's and what a closed corte left with her
  const handInWords = mineHandIn(shift.toHandIn, shift.toHandInUsd);
  const handIn =
    shift.toHandIn > 0 || tipLines.length > 0 || shift.handedIn.length > 0 ? (
      <div
        className={`mine-card mine-hand-in${shift.toHandIn > 0 ? '' : ' is-settled'}`}
        data-testid="mine-hand-in"
      >
        {/* #1510: the same words, with the amount as big as "Mis ventas" */}
        {shift.toHandIn > 0 && (
          <h3>
            {T.toHandInParts.before}{' '}
            {/* TM-2105: with dollars, what changes hands ("US$20.00 al cajero y recibe $85.00") */}
            <b className="mine-big" data-testid="mine-hand-in-amount">
              {handInWords.big}
            </b>{' '}
            {handInWords.rest}{' '}
            {shift.toHandIn > shift.toHandInClosed && (
              <span className="mine-hint" data-testid="mine-hand-in-hint">
                {T.toHandInHint}
              </span>
            )}
          </h3>
        )}
        {/* TM-2100: what she already handed in, one quiet line per receipt */}
        {shift.handedIn.map((h) => (
          <p key={h.id} className="mine-tip-line is-done" data-testid="mine-handed-in">
            {handedInLine(h.amount, h.usd, h.cashier, stampOf(h.at))}
          </p>
        ))}
        {tipLines}
        {/* #1511: the open shift her cash counts in, so the cashier knows where to look */}
        {shift.toHandInShifts.map((s) => (
          <p key={s.shiftId} className="mine-hint" data-testid="mine-hand-in-shift">
            {T.toHandInShift(formatCentavos(s.amount), s.cashier)}
          </p>
        ))}
        {shift.toHandInClosed > 0 && (
          <p className="mine-hint" data-testid="mine-hand-in-closed">
            {T.toHandInClosed(formatCentavos(shift.toHandInClosed))}
          </p>
        )}
      </div>
    ) : null;
  // #1502: what a manager wrote off of a closed corte's cash: said, never as owed
  const writtenOff =
    shift.writtenOffClosed > 0 ? (
      <p className="mine-hint" role="status" data-testid="mine-written-off">
        {T.writtenOffClosed(formatCentavos(shift.writtenOffClosed))}
      </p>
    ) : null;

  // #1507: her day's sales and tips stay when no cash shift is open (between two cashiers)
  const hasDay = shift.hasDay;

  return (
    <section className="mine" data-testid="mine" aria-label={T.title}>
      {!hasDay ? (
        <>
          {handIn}
          {writtenOff}
          <div className="mine-empty" data-testid="mine-no-shift">
            <strong>{T.noShiftTitle}</strong>
            <span>{T.noShiftBody}</span>
          </div>
        </>
      ) : (
        <div className="mine-figures">
          {handIn}
          {writtenOff}
          <div className="mine-card mine-sales">
            <h3>{T.sales}</h3>
            <p className="mine-big" data-testid="mine-sales">
              {formatCentavos(shift.sales)}
            </p>
            <p className="mine-hint" data-testid="mine-sales-hint">
              {T.salesHint(shift.billsPaid, shift.tablesServed)}
            </p>
            {/* #1640: a bill she sold part of with someone else, and with whom */}
            {shift.handedBills.map((bill) => (
              <p key={bill.orderId} className="mine-hint" data-testid="mine-handed-bill">
                {(bill.gave ? T.handedGave : T.handedGot)(
                  orderTitle({
                    channel: bill.channel,
                    table_label: bill.tableLabel,
                    name: bill.name,
                  }),
                  formatCentavos(bill.amount),
                  bill.other,
                )}
              </p>
            ))}
            <p className="mine-hint" data-testid="mine-sales-explain">
              {T.salesExplain}
            </p>
          </div>
          <div className="mine-card">
            <h3>{T.tips}</h3>
            <p className="mine-big" data-testid="mine-tips">
              {formatCentavos(shift.tips)}
            </p>
            <p className="mine-hint" data-testid="mine-tips-explain">
              {T.tipsExplain}
            </p>
            {shift.tipsByMethod.length === 0 ? (
              <p className="mine-hint">{T.tipsNone}</p>
            ) : (
              <ul className="mine-methods" data-testid="mine-tips-methods">
                {shift.tipsByMethod.map((each) => (
                  <li key={each.method}>
                    <span>{T.methods[each.method] ?? T.methods.other}</span>
                    <span className="mine-amount">{formatCentavos(each.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className="mine-open">
        <h3>
          {T.openTitle}
          {shift.open.length > 0 && (
            <span className="mine-owed" data-testid="mine-owed">
              {T.owed(formatCentavos(shift.openOwed))}
            </span>
          )}
        </h3>
        {shift.open.length > 0 && (
          <p className="mine-hint" data-testid="mine-hand-over-note">
            {T.handOverNote(shift.open.length)}
          </p>
        )}
        {done !== null && (
          <p className="mine-done" role="status" data-testid="mine-done">
            {done}
          </p>
        )}
        {shift.open.length === 0 ? (
          <p className="mine-note" data-testid="mine-open-none">
            {T.openNone}
          </p>
        ) : (
          <ul className="mine-tables" aria-label={T.openCount(shift.open.length)}>
            {shift.open.map((table) => (
              <li key={table.orderId} className="mine-table" data-order-id={table.orderId}>
                <div className="mine-table-name">
                  <strong>{titleOf(table)}</strong>
                  <span className="mine-hint">{table.folio}</span>
                </div>
                <span className="mine-amount" data-testid="mine-table-owed">
                  {table.partPaid
                    ? T.owed(formatCentavos(table.owed))
                    : formatCentavos(table.total)}
                </span>
                <button
                  type="button"
                  className="btn btn-outline btn-pos"
                  onClick={() => {
                    setError(null);
                    setDone(null);
                    setHanding(table);
                  }}
                >
                  {T.handOver}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* #1806: the tables she handed on, and whose their tips are from now on */}
      <HandedAwayList rows={shift.handedAway} />

      <ReadyAlertSwitch />

      <div
        className={
          shift.pendingOrders > 0 || shift.refusedOrders > 0 ? 'mine-sync is-pending' : 'mine-sync'
        }
        data-testid="mine-sync"
      >
        {shift.refusedOrders > 0 && (
          <p data-testid="mine-refused">
            <strong>{T.refused(shift.refusedOrders)}</strong>
          </p>
        )}
        {shift.pendingOrders > 0 && (
          <p>
            <strong>{T.pending(shift.pendingOrders)}</strong> {T.pendingExplain}
          </p>
        )}
        {shift.pendingOrders === 0 && shift.refusedOrders === 0 && <p>{T.synced}</p>}
      </div>

      {handing !== null && (
        <HandOverNames
          title={T.handOverTitle(titleOf(handing))}
          subtitle={T.handOverTo}
          tipRule={
            // her own table: it counts unless a hand-over the server marked gave it to her
            handing.confirmed
              ? S.pos.floor.actions.tipRule.counts
              : S.pos.floor.actions.tipRule.manager(handing.keeper)
          }
          label={T.handOver}
          people={others}
          disabled={commands === null || busy}
          error={error}
          empty={S.pos.floor.actions.noWaiters}
          onClose={() => {
            setHanding(null);
          }}
          onPick={(person) => {
            const table = handing;
            setBusy(true);
            setError(null);
            commands?.changeWaiter(table.orderId, person.id).then(
              () => {
                setBusy(false);
                setHanding(null);
                setDone(
                  table.confirmed
                    ? T.handed(titleOf(table), person.name)
                    : T.handed(titleOf(table), person.name, table.keeper),
                );
              },
              (failure: unknown) => {
                setBusy(false);
                setError(messageOf(failure));
              },
            );
          }}
        />
      )}
    </section>
  );
}
