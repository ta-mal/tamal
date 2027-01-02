import type { CashMovement, Centavos, DenominationCount, Shift } from '@tamal/api-client';
import { PosError } from '../../../local/orderDocs';
import { useOrderCommands } from '../../../local/orderStore';
import { FixChangeSheet } from '../order/FixChangeSheet';
import {
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { localDb, useSyncState } from '../../../local/store';
import { localWrites } from '../../../local/writes';
import {
  type CashApproval as Approval,
  type DeskCashSale,
  readLastClosedShift,
  readRecountBlock,
  useCashDesk,
  useShiftCommands,
} from '../../../local/shiftStore';
import { isHeld, mayRecount, standingFloat } from '../../../local/shiftRules';
import { hiddenDropAmounts, maySeeDrawerCash } from '../../../local/blindCount';
import { HAND_IN_REASON, SAFE_DROP_REASON, TIP_PAYOUT_REASON } from '@tamal/tickets';
import { HandIns } from './HandIns';
import { FacturasPending } from './FacturasPending';
import { EarlyCashRow } from './EarlyCash';
import { takeFloatFocus } from '../../../local/drawerState';
import { owedOf, tipsOwedLine } from './owed';
import { LeftHandIns } from './LeftHandIns';
import { SafeDropSheet } from './SafeDropSheet';
import { RevertedHandIns } from './RevertedHandIns';
import { TipsReversed } from './TipsReversed';
import { DoubleChargeCorte } from '../DoubleChargeList';
import { HeldNote } from './HeldNote';
import { NoPinRow } from './NoPinRow';
import {
  OpenedLine,
  StaffTodayRow,
  StaleShiftNotice,
  useCajaStamps,
  useShiftDay,
} from './ShiftHead';
import { OpenTablesAsk, readOpenTables } from './OpenTablesAsk';
import { Ledger } from './Ledger';
import type { Authority } from '../../../pin/authority';
import { usePosContext } from '../PosContext';
import { CashApproval } from './CashApproval';
import { correctionAsk, type CorrectionAsk } from './correctionAsk';
import { recountAskOf, type RecountAsk } from './recountAsk';
import { readCashReasons, readShiftReport, shiftReportLines } from '../../../local/shiftReport';
import { CorteCases } from './CorteCases';
import { CloseStep } from './ReasonStep';
import { PastCortes } from './PastCortes';
import { useTabletErp } from '../../../shell/tabletErp';
import { mayOpenPastCortes } from './pastCorteRules';
import { PAST_ES } from './pastCortesStrings';
import { closedByOf } from './closedBy';
import { P as PRINT } from '../../../print/printStrings';
import { printQueue } from '../../../print/service';
import { ShiftPrintStatus } from '../../../print/ShiftPrintStatus';
import { printShiftReport } from '../../../print/shiftPrint';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { parsePesos, pesosText } from '../pay/pesos';
import { messageOf } from '../useOrderActions';
import {
  countTotal,
  DENOMINATIONS,
  type Counts,
  differenceOf,
  nextDenomination,
  stepCount,
  toCounted,
} from './count';
import '../orderSheet.css';
import '../pay.css';
import './cash.css';

const T = S.pos.cash;
const PT = PRINT.shiftReport;
/** #1810: the location's cash-out reason "Cambio" (the change fund); its form points at "Corregir cambio". */
const CHANGE_FUND_REASON = 'change_fund';

type RecountBlock = NonNullable<Awaited<ReturnType<typeof readRecountBlock>>>;

/** The text key for a person who may reopen (#1105), for the blocks that say "ask a manager". */
const MANAGER_BLOCK = {
  shift_refused: 'shift_refused_manager',
  shift_misplaced: 'shift_misplaced_manager',
  recount_refused_second: 'recount_refused_second',
} as const;

interface Reason {
  code: string;
  label: string;
}
type Panel =
  | { kind: 'move'; type: 'cash_in' | 'cash_out' }
  | { kind: 'drop' }
  | { kind: 'fixChange'; sale: DeskCashSale }
  | { kind: 'correct'; movement: CashMovement; toZero?: true }
  | { kind: 'close' }
  // #1822: "Hay 4 mesas abiertas. ¿Cerrar el turno de todos modos?", before the count
  | { kind: 'openTables'; tables: string[]; unsent: number; partial: number }
  | null;

/**
 * The cash drawer of this tablet (#175): open the shift with a float, record cash in and out,
 * fix a typo with a correction, and close by counting. The close is blind: what the drawer
 * should hold, what was counted and the difference appear only after the count is saved.
 * Everything is written on the tablet, so it works with no network.
 */
export function CashScreen() {
  const commands = useShiftCommands();
  const orderCommands = useOrderCommands();
  const { desk, ready } = useCashDesk();
  const [panel, setPanel] = useState<Panel>(null);
  // #1666: the shift whose drawer a cashier's drop overdrew, said on that shift's Caja after
  // the save (a later shift, on this tablet or after a close elsewhere, does not show it)
  const [dropOver, setDropOver] = useState<string | null>(null);
  // TM-2278: the same for a cashier's Salida
  const [outOver, setOutOver] = useState<string | null>(null);
  const [finished, setFinished] = useState<string | null>(null);
  const [past, setPast] = useState(false);
  const [reasons, setReasons] = useState<Reason[]>([]);
  const { changes, hasSnapshot } = useSyncState();
  const pos = usePosContext();
  // #2000: none while the tablet's clock is off (Tamal is not asked; the clock note says why)
  const tamal = useTabletErp();
  // The shift this tablet closed last, offered for a recount while no shift is open (#175).
  const [last, setLast] = useState<Shift | null>(null);
  const deviceId = pos?.deviceId ?? null;
  useEffect(() => {
    if (deviceId === null) return;
    let stopped = false;
    void localDb()
      .then((db) => readLastClosedShift(db, deviceId))
      .then(
        (found) => {
          if (!stopped) setLast(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [deviceId, changes, desk, finished]);
  // Why a recount cannot go yet (#1019): read again when a sync, a push or a write moved the data.
  const { outbox } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  // undefined: not read yet, so the button stays off without a line.
  const [block, setBlock] = useState<RecountBlock | null | undefined>(undefined);
  useEffect(() => {
    setBlock(undefined);
  }, [finished]);
  useEffect(() => {
    if (finished === null) return;
    let stopped = false;
    void localDb()
      .then((db) => readRecountBlock(db, finished))
      .then(
        (found) => {
          if (!stopped) setBlock(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [finished, changes, outbox, writes]);
  // #1770 (proposed, "caja-de-ayer"): the open drawer's business day against today's, on the
  // server's clock; read here, before any early return, and again every minute
  const day = useShiftDay(desk?.shift ?? null, desk?.location ?? null);
  // #1776: the ledger's times (and the opening's with no day) on the same clock and zone
  const stampOf = useCajaStamps(desk?.location ?? null);
  const recountable = (shift: Shift | null) =>
    shift !== null &&
    pos !== null &&
    shift.resolution?.counted_cash == null &&
    !(shift.flags ?? []).includes('sync_conflict') &&
    mayRecount(shift, pos.staffId, pos.permissions);
  useEffect(() => {
    // Read again when a sync changed the local data, and after a failed read (the database busy
    // with the sync's own write): a list read once and left empty would leave the reason field
    // with nothing to pick.
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const read = (attempt: number) => {
      void localDb()
        .then(readCashReasons)
        .then(
          (found) => {
            if (!stopped) setReasons(found);
          },
          () => {
            if (!stopped && attempt < 5)
              retry = setTimeout(() => {
                read(attempt + 1);
              }, 500);
          },
        );
    };
    read(0);
    return () => {
      stopped = true;
      clearTimeout(retry);
    };
  }, [changes]);

  // Until the tablet holds its first download, the cashier is not in its staff list yet and a
  // shift could not be opened ("No tienes permiso"): nothing is offered before that (#739).
  // TODO: offline or failing first download leaves Caja empty; show a Spanish status like FloorScreen.
  if (commands === null || !ready || hasSnapshot !== true) return null;
  // #2000 (proposed, "cortes-anteriores"): read or reprint a past corte, open shift or not
  const seesPast = tamal !== null && pos !== null && mayOpenPastCortes(pos.permissions);
  const openPast = () => {
    setPast(true);
  };
  if (past) {
    return (
      <PastCortes
        onBack={() => {
          setPast(false);
        }}
      />
    );
  }
  if (finished !== null) {
    return (
      <Closed
        shiftId={finished}
        canRecount={recountable(last?.id === finished ? last : null)}
        held={last?.id === finished && isHeld(last)}
        block={block}
        manager={pos?.permissions.includes('pos.reopen') === true}
        version={changes}
        // #175 (proposed, "recontar-pin"): the closer's recount needs another manager's PIN
        recountAsk={
          pos !== null && last?.id === finished
            ? recountAskOf(last, pos.staffId, pos.authority)
            : null
        }
        onRecount={(counted, reason, approval) =>
          commands.recount(finished, { counted, reason, ...(approval ? { approval } : {}) })
        }
        onDone={() => {
          setFinished(null);
        }}
      />
    );
  }
  if (desk === null) {
    return (
      <OpenForm
        deviceId={deviceId}
        onOpen={(cents) => commands.open(cents)}
        {...(seesPast ? { onPastCortes: openPast } : {})}
        lastHeld={
          last !== null &&
          pos !== null &&
          (last.flags ?? []).includes('sync_conflict') &&
          mayRecount(last, pos.staffId, pos.permissions)
        }
        {...(last !== null && recountable(last)
          ? {
              onRecountLast: () => {
                setFinished(last.id);
              },
            }
          : {})}
      />
    );
  }

  const close = () => {
    setPanel(null);
  };
  // #1822 (proposed, "mesas-abiertas"): with tables still open, asked once before the count
  const shiftNow = desk.shift;
  const askClose = () => {
    void readOpenTables(shiftNow).then(
      (open) => {
        setPanel(open.tables.length > 0 ? { kind: 'openTables', ...open } : { kind: 'close' });
      },
      () => {
        setPanel({ kind: 'close' }); // an unreadable list never blocks the close
      },
    );
  };
  // A person without the cash permission has a manager's PIN allow each movement (#1028)
  const askManager =
    pos !== null && !pos.permissions.includes('pos.cash_movement') ? pos.authority : null;
  // #1666 (proposed, "conteo-ciego"): the open drawer's figure, by the server's rule
  const seesCash = maySeeDrawerCash(pos?.permissions ?? [], false);
  // #1530: and a correction of a closed corte's receipt asks one who may reopen, before it saves
  const askToCorrect = (movement: CashMovement) =>
    pos === null
      ? null
      : correctionAsk(movement.id, desk.managerFixes, pos.permissions, pos.authority);
  const labelOf = (code: string) =>
    reasons.find((r) => r.code === code)?.label ??
    (code === HAND_IN_REASON
      ? T.handInReason
      : code === TIP_PAYOUT_REASON
        ? T.tipPayoutReason
        : code === SAFE_DROP_REASON
          ? T.safeDropReason
          : ((T.writeOffReason as Record<string, string | undefined>)[code] ?? code));
  return (
    <section className="cash" aria-labelledby="cash-title">
      <header className="cash-head">
        <div>
          <h2 id="cash-title">{T.title}</h2>
          {/* #1736 (proposed, "caja-con-fondo"): who opened it and when; the float to a manager */}
          <OpenedLine
            shift={desk.shift}
            staffNames={desk.staffNames}
            permissions={pos?.permissions ?? []}
            day={day}
            stampOf={stampOf}
          />
          <StaffTodayRow />
          <FacturasPending />
          <NoPinRow />
        </div>
        <button
          type="button"
          className="btn btn-primary btn-pos"
          disabled={desk.expected === null}
          onClick={askClose}
        >
          {T.close}
        </button>
      </header>
      {/* #1770 (proposed, "caja-de-ayer"): yesterday's drawer says so, and closes from here */}
      {panel?.kind !== 'close' && (
        <StaleShiftNotice day={day} disabled={desk.expected === null} onClose={askClose} />
      )}
      {desk.expected === null && (
        <p className="alert alert-error" role="alert" data-testid="cash-too-big">
          {T.tooBig}
        </p>
      )}
      {/* #1656 (proposed, "retiro-fuerte"): the drawer's cash now, the very sum the close saves
          as "Debía haber"; out of view while counting. #1666 (proposed, "conteo-ciego"): shown
          only to one who may reopen, so a cashier's count stays blind (design 08 section 6.2) */}
      <div className="cash-now">
        {seesCash && desk.expected !== null && panel?.kind !== 'close' && (
          <p className="cash-now-figure" data-testid="cash-now">
            <span>{T.cashNow}</span>
            <strong>{formatCentavos(desk.expected)}</strong>
          </p>
        )}
        <button
          type="button"
          className="btn btn-outline btn-pos"
          onClick={() => {
            setDropOver(null);
            setPanel({ kind: 'drop' });
          }}
        >
          {T.safeDrop}
        </button>
      </div>
      {dropOver === desk.shift.id && (
        <p className="alert alert-warning" role="status" data-testid="safe-drop-over-saved">
          {T.safeDropOverSaved}
        </p>
      )}
      {outOver === desk.shift.id && (
        <p className="alert alert-warning" role="status" data-testid="cash-out-over-saved">
          {T.cashOutOverSaved}
        </p>
      )}
      <div className="cash-actions">
        <button
          type="button"
          className="btn btn-outline btn-pos"
          onClick={() => {
            setPanel({ kind: 'move', type: 'cash_in' });
          }}
        >
          {T.newIn}
        </button>
        <button
          type="button"
          className="btn btn-outline btn-pos"
          onClick={() => {
            setOutOver(null);
            setPanel({ kind: 'move', type: 'cash_out' });
          }}
        >
          {T.newOut}
        </button>
        {seesPast && (
          <button type="button" className="btn btn-outline btn-pos" onClick={openPast}>
            {PAST_ES.open}
          </button>
        )}
      </div>
      {/* #1954 (proposed, "caja-cerrada"): cash taken here before this drawer opened */}
      <EarlyCashRow deviceId={deviceId} />
      <HandIns
        handIns={desk.handIns}
        others={desk.otherHandIns}
        tips={desk.tipsOwed}
        staffNames={desk.staffNames}
        onReceive={(staffId) => commands.receiveHandIn(staffId)}
      />
      <LeftHandIns
        rows={desk.leftHandIns}
        mayReopen={pos?.permissions.includes('pos.reopen') === true}
        authority={pos?.authority ?? null}
        onReceive={(staffId, approval) => commands.receiveLeftHandIn(staffId, approval)}
        onWriteOff={(staffId, reason, approval) =>
          commands.writeOffLeftHandIn(staffId, reason, approval)
        }
      />
      <TipsReversed rows={desk.tipsReversed} />
      <DoubleChargeCorte shiftId={desk.shift.id} />
      <RevertedHandIns rows={desk.revertedHandIns} />
      <Ledger
        desk={desk}
        stampOf={stampOf}
        hidden={hiddenDropAmounts(desk.movements, pos?.staffId ?? null, pos?.permissions ?? [])}
        labelOf={labelOf}
        onCorrect={(movement) => {
          setPanel({ kind: 'correct', movement });
        }}
        onRemoveTwice={(movement) => {
          // #1508: a person who may not record cash gets the sheet, already filled in: only the
          // manager's PIN is left to type; #1530: so does one who may not reopen, for a closed
          // corte's receipt
          // TODO: #1556 a test of this branch (the sheet on $0.00 with the manager pad)
          if (askToCorrect(movement) !== null) {
            setPanel({ kind: 'correct', movement, toZero: true });
            return Promise.resolve();
          }
          return commands.correct(movement.id, {
            rightAmount: 0,
            reasonCode: movement.reason_code,
            note: null,
          });
        }}
      />
      {panel?.kind === 'move' && (
        <MovementSheet
          type={panel.type}
          reasons={reasons}
          authority={askManager}
          sales={desk.cashSales}
          onFixChange={(sale) => {
            setPanel({ kind: 'fixChange', sale });
          }}
          cashNow={desk.expected}
          seesCash={seesCash}
          onSavedOver={() => {
            // TODO: #1677 a Salida and its correction can probe the drawer through this notice
            setOutOver(desk.shift.id);
          }}
          onSave={(input) => commands.record({ kind: panel.type, ...input })}
          onClose={close}
        />
      )}
      {panel?.kind === 'fixChange' && pos !== null && (
        <FixChangeSheet
          folio={panel.sale.folio}
          payment={panel.sale.payment}
          given={panel.sale.given}
          authority={pos.authority}
          mayAlone={
            panel.sale.payment.created_by === pos.staffId &&
            pos.permissions.includes('pos.cash_movement')
          }
          onClose={close}
          onConfirm={async (input) => {
            if (orderCommands === null) throw new PosError('not_found', 'the tablet has no orders');
            await orderCommands.fixChange(panel.sale.orderId, {
              ...input,
              paymentId: panel.sale.payment.id,
            });
          }}
        />
      )}
      {panel?.kind === 'drop' && (
        <SafeDropSheet
          cashNow={desk.expected}
          float={standingFloat(desk.shift)}
          seesCash={seesCash}
          authority={askManager}
          onSave={(input) =>
            commands.record({ kind: 'withdrawal', reasonCode: SAFE_DROP_REASON, ...input })
          }
          onSavedOver={() => {
            // TODO: #1677 a drop and its correction can probe the drawer through this notice
            setDropOver(desk.shift.id);
          }}
          onClose={close}
        />
      )}
      {panel?.kind === 'correct' && (
        <CorrectSheet
          movement={panel.movement}
          toZero={panel.toZero === true}
          reasons={
            reasons.some((r) => r.code === panel.movement.reason_code)
              ? reasons
              : [
                  // the movement's own reason (a receipt's "Entrega de mesero") is not in the list
                  { code: panel.movement.reason_code, label: labelOf(panel.movement.reason_code) },
                  ...reasons,
                ]
          }
          authority={pos?.authority ?? null}
          ask={askToCorrect(panel.movement)}
          onSave={(input) => commands.correct(panel.movement.id, input)}
          onClose={close}
        />
      )}
      {panel?.kind === 'openTables' && (
        <OpenTablesAsk
          tables={panel.tables}
          unsent={panel.unsent}
          partial={panel.partial}
          onGo={() => {
            setPanel({ kind: 'close' });
          }}
          onBack={close}
        />
      )}
      {panel?.kind === 'close' && (
        // #1998 (proposed, "falta-motivo"): a count that differs asks why before it closes
        <CloseStep
          shiftId={desk.shift.id}
          expected={desk.expected}
          onSave={async (counted, note) => {
            const closed = await commands.close({ counted, note });
            close();
            setFinished(closed.id);
          }}
          onClose={close}
          count={(done) => (
            <CloseSheet
              tooBig={desk.expected === null}
              waitingHandIns={desk.handIns.length > 0}
              handIns={
                <HandIns
                  handIns={desk.handIns}
                  tips={desk.tipsOwed}
                  onReceive={(staffId) => commands.receiveHandIn(staffId)}
                />
              }
              handInsLeft={desk.handIns.reduce((sum, h) => sum + h.pending, 0)}
              tipsLeft={desk.tipsOwedHere}
              mayLeaveHandIns={pos?.permissions.includes('pos.reopen') === true}
              onSave={(counted) => done(counted)}
              onClose={close}
            />
          )}
        />
      )}
    </section>
  );
}

function OpenForm({
  deviceId,
  onOpen,
  onPastCortes,
  onRecountLast,
  lastHeld,
}: {
  deviceId: string | null;
  onOpen: (cents: number) => Promise<unknown>;
  /** #2000: present when this person may read past cortes ("Ver cortes anteriores"). */
  onPastCortes?: () => void;
  /** Present when this tablet's last closed shift may be counted again by this person. */
  onRecountLast?: () => void;
  /** The last closed shift is held: this person would count it again, but a manager clears it first (#1028). */
  lastHeld: boolean;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  // #1954: arrived by "Caja cerrada · Abrir turno": the float is the one thing to type
  const [focus] = useState(() => takeFloatFocus());
  const submit = async () => {
    const cents = parsePesos(text);
    if (cents === null) {
      setError(S.pos.errors.invalid_amount);
      return;
    }
    setBusy(true);
    try {
      await onOpen(cents);
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  };
  return (
    <section className="cash cash-open" aria-labelledby="cash-title">
      <h2 id="cash-title">{T.noShiftTitle}</h2>
      <p className="cash-sub">{T.noShiftBody}</p>
      <EarlyCashRow deviceId={deviceId} />
      <StaffTodayRow />
      <FacturasPending />
      <NoPinRow />
      <label htmlFor={id} className="cash-label">
        {T.floatLabel}
      </label>
      <div className="pos-money">
        <span aria-hidden="true">$</span>
        <input
          id={id}
          className="pos-input"
          inputMode="decimal"
          autoComplete="off"
          autoFocus={focus}
          placeholder="0.00"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
        />
      </div>
      {error !== null && (
        <p className="alert alert-error pos-pay-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="btn btn-primary btn-pos pos-submit"
        disabled={busy}
        onClick={() => void submit()}
      >
        {T.open}
      </button>
      <p className="cash-note">{T.noNetwork}</p>
      {onPastCortes !== undefined && (
        <button type="button" className="btn btn-outline btn-pos" onClick={onPastCortes}>
          {PAST_ES.open}
        </button>
      )}
      {onRecountLast !== undefined && (
        <button type="button" className="btn btn-outline btn-pos" onClick={onRecountLast}>
          {T.recountLast}
        </button>
      )}
      {lastHeld && (
        <p className="cash-note" role="status" data-testid="cash-last-held">
          {T.lastHeld}
        </p>
      )}
    </section>
  );
}

interface SaveSheetProps {
  title: string;
  hint?: string;
  error: string | null;
  busy: boolean;
  onSave: () => void;
  onClose: () => void;
  saveLabel?: string;
  /** True while the form cannot be saved yet. */
  disabled?: boolean;
  /** A manager's PIN saves it (#1028): there is no save button. */
  noSave?: boolean;
  /** A line pinned in the footer above the buttons, so a long form never hides it (#1426). */
  footerNote?: React.ReactNode;
  children: React.ReactNode;
}

function SaveSheet(props: SaveSheetProps) {
  return (
    <Sheet
      title={props.title}
      {...(props.hint === undefined ? {} : { subtitle: props.hint })}
      onClose={props.onClose}
      footer={
        <>
          {props.footerNote}
          <button type="button" className="btn btn-outline btn-pos" onClick={props.onClose}>
            {T.cancel}
          </button>
          {props.noSave !== true && (
            <button
              type="button"
              className="btn btn-primary btn-pos pos-submit"
              disabled={props.busy || props.disabled === true}
              onClick={props.onSave}
            >
              {props.saveLabel ?? T.save}
            </button>
          )}
        </>
      }
    >
      <div className="cash-form">
        {props.children}
        {props.error !== null && (
          <p className="alert alert-error pos-pay-error" role="alert">
            {props.error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/** Runs a save once at a time; a refusal is shown in words and the sheet stays open. */
function useSave(onClose: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const run = (work: () => Promise<unknown>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    work().then(
      () => {
        onClose();
      },
      (failure: unknown) => {
        setError(messageOf(failure));
        setBusy(false);
        inFlight.current = false;
      },
    );
  };
  return { error, setError, busy, run };
}

function ReasonField(props: {
  reasons: Reason[];
  value: string;
  onChange: (code: string) => void;
}) {
  const id = useId();
  return (
    <>
      <label htmlFor={id} className="cash-label">
        {T.reason}
      </label>
      <select
        id={id}
        className="pos-input"
        value={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      >
        <option value="">{T.reasonPick}</option>
        {props.reasons.map((r) => (
          <option key={r.code} value={r.code}>
            {r.label}
          </option>
        ))}
      </select>
    </>
  );
}

/**
 * `replaceOnFocus` (#1508): the field opens focused with its whole text selected, and a tap on it
 * selects it all again, so typing a new amount replaces the old one and never appends to it.
 */
function AmountField(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  replaceOnFocus?: boolean;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (props.replaceOnFocus !== true) return;
    field.current?.focus();
    field.current?.select();
  }, [props.replaceOnFocus]);
  return (
    <>
      <label htmlFor={id} className="cash-label">
        {props.label}
      </label>
      <div className="pos-money">
        <span aria-hidden="true">$</span>
        <input
          id={id}
          ref={field}
          className="pos-input"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={props.value}
          {...(props.replaceOnFocus === true
            ? {
                onFocus: (event: FocusEvent<HTMLInputElement>) => {
                  event.currentTarget.select();
                },
                // a tap puts the caret where it landed: select it all again
                onClick: (event: MouseEvent<HTMLInputElement>) => {
                  event.currentTarget.select();
                },
              }
            : {})}
          onChange={(event) => {
            props.onChange(event.target.value);
          }}
        />
      </div>
    </>
  );
}

/** Exported for its tests (`MovementSheet.test.tsx`). */
export function MovementSheet(props: {
  type: 'cash_in' | 'cash_out';
  reasons: Reason[];
  /** Set for a person without `pos.cash_movement`: a manager's PIN saves it (#1028). */
  authority: Authority | null;
  /** #1810: this drawer's latest cash sales, for "Corregir cambio" under the reason "Cambio". */
  sales: readonly DeskCashSale[];
  /** #1810: a sale picked for "Corregir cambio": this sheet closes and its own sheet opens. */
  onFixChange: (sale: DeskCashSale) => void;
  /** TM-2278: the drawer's cash now (the desk's `expected`); null: too big. */
  cashNow: Centavos | null;
  /** TM-2278, #1666: the person may see what the drawer should hold (`maySeeDrawerCash`). */
  seesCash: boolean;
  /** TM-2278: a Salida saved by one who does not see the drawer was more than it held. */
  onSavedOver: () => void;
  onSave: (input: {
    amount: number;
    reasonCode: string;
    note: string;
    approval?: Approval;
  }) => Promise<unknown>;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [picking, setPicking] = useState(false);
  const noteId = useId();
  const typed = parsePesos(amount);
  // TM-2278 (proposed, "salida-aviso"): Retiro's rule (#1656, #1666) for the other cash out: the
  // cash now in the subtitle and the warning while typing for one who sees the drawer; words
  // with no amount after the save for one who does not. Stored either way, marked on the corte.
  const cashOut = props.type === 'cash_out';
  const over =
    cashOut && typed !== null && typed > 0 && props.cashNow !== null && typed > props.cashNow;
  const saved = () => {
    if (over && !props.seesCash) props.onSavedOver();
    props.onClose();
  };
  const save = useSave(saved);
  // #1810 (proposed, "corregir-cambio"): a cash out for "Cambio" is often change given wrong
  const changeHint = cashOut && reason === CHANGE_FUND_REASON;
  const now = props.cashNow === null ? '—' : formatCentavos(props.cashNow);
  return (
    <SaveSheet
      title={props.type === 'cash_in' ? T.newIn : T.newOut}
      {...(cashOut && props.seesCash ? { hint: `${T.cashNow}: ${now}` } : {})}
      error={save.error}
      busy={save.busy}
      noSave={props.authority !== null}
      onClose={props.onClose}
      onSave={() => {
        const cents = parsePesos(amount);
        if (cents === null) {
          save.setError(S.pos.errors.invalid_amount);
          return;
        }
        save.run(() => props.onSave({ amount: cents, reasonCode: reason, note }));
      }}
    >
      <AmountField label={T.amount} value={amount} onChange={setAmount} />
      {over && props.seesCash && props.cashNow !== null && (
        <p className="alert alert-warning" role="status" data-testid="cash-out-over">
          {T.safeDropOver(formatCentavos(props.cashNow))}
        </p>
      )}
      <ReasonField
        reasons={props.reasons}
        value={reason}
        onChange={(code) => {
          setReason(code);
          setPicking(false);
        }}
      />
      {changeHint && (
        <div className="cash-change-hint" data-testid="change-fix-hint">
          <p className="cash-note">{S.pos.changeFix.hint}</p>
          {!picking ? (
            <button
              type="button"
              className="btn btn-outline btn-pos"
              onClick={() => {
                setPicking(true);
              }}
            >
              {S.pos.changeFix.button}
            </button>
          ) : props.sales.length === 0 ? (
            <p className="cash-note">{S.pos.changeFix.noSales}</p>
          ) : (
            <ul className="cash-sales" aria-label={S.pos.changeFix.pick}>
              {props.sales.map((sale) => (
                <li key={sale.payment.id}>
                  <button
                    type="button"
                    className="btn btn-outline btn-pos"
                    data-testid="change-fix-sale"
                    onClick={() => {
                      props.onFixChange(sale);
                    }}
                  >
                    {S.pos.changeFix.sale(
                      sale.folio,
                      formatCentavos(sale.payment.amount),
                      formatCentavos(sale.payment.change ?? 0),
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <label htmlFor={noteId} className="cash-label">
        {T.note}
      </label>
      <input
        id={noteId}
        className="pos-input"
        value={note}
        maxLength={500}
        onChange={(event) => {
          setNote(event.target.value);
        }}
      />
      {props.authority !== null && (
        <CashApproval
          authority={props.authority}
          formReady={typed !== null && typed > 0 && reason !== ''}
          onApproved={async (manager, keys) => {
            if (typed === null) return;
            await props.onSave({
              amount: typed,
              reasonCode: reason,
              note,
              approval: { staffId: manager.id, keys },
            });
            saved();
          }}
        />
      )}
    </SaveSheet>
  );
}

function CorrectSheet(props: {
  movement: CashMovement;
  /** #1508: opens on $0.00 (the receipt another drawer also took is taken out of this one). */
  toZero: boolean;
  reasons: Reason[];
  /** The tablet's PIN check; used only when `ask` is set (null only with no POS context). */
  authority: Authority | null;
  /**
   * Set when the person may not correct it alone (`correctionAsk`): a manager's PIN saves it,
   * #1028 without `pos.cash_movement`, #1530 a closed corte's receipt without `pos.reopen`.
   */
  ask: CorrectionAsk | null;
  onSave: (input: {
    rightAmount: number;
    reasonCode: string;
    note: string;
    approval?: Approval;
  }) => Promise<unknown>;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(props.toZero ? '0.00' : pesosText(props.movement.amount));
  // #1508: the movement's own reason is the usual one for fixing its amount: one tap fewer
  const [reason, setReason] = useState(props.movement.reason_code);
  const save = useSave(props.onClose);
  const typed = parsePesos(amount);
  const { ask } = props;
  return (
    <SaveSheet
      title={T.correctTitle}
      hint={T.correctHint(formatCentavos(props.movement.amount))}
      error={save.error}
      busy={save.busy}
      noSave={ask !== null}
      onClose={props.onClose}
      onSave={() => {
        const cents = parsePesos(amount);
        if (cents === null) {
          save.setError(S.pos.errors.invalid_amount);
          return;
        }
        save.run(() => props.onSave({ rightAmount: cents, reasonCode: reason, note: '' }));
      }}
    >
      <AmountField label={T.rightAmount} value={amount} onChange={setAmount} replaceOnFocus />
      <ReasonField reasons={props.reasons} value={reason} onChange={setReason} />
      {ask?.closedCorte === true && (
        <p className="cash-note" role="note" data-testid="cash-correct-closed">
          {T.correctClosedNote}
        </p>
      )}
      {ask !== null && props.authority !== null && (
        <CashApproval
          authority={props.authority}
          approvers={ask.approvers}
          {...(ask.closedCorte
            ? { typePin: T.correctTypePin, noApprovers: T.correctNoApprovers }
            : {})}
          formReady={typed !== null && reason !== ''}
          onApproved={async (manager, keys) => {
            if (typed === null) return;
            await props.onSave({
              rightAmount: typed,
              reasonCode: reason,
              note: '',
              approval: { staffId: manager.id, keys },
            });
            props.onClose();
          }}
        />
      )}
    </SaveSheet>
  );
}

/** The blind count: only what was counted shows, never what the drawer should hold. */
function CloseSheet(props: {
  /** The drawer sum passes the money cap (#1000): the same notice as Caja, and no save. */
  tooBig: boolean;
  /** #1449: a waiter still holds cash at the table: say it is not in the count. */
  waitingHandIns?: boolean;
  /** #1474: the "Recibir" rows, so the cash is received on the sheet itself. */
  handIns?: ReactNode;
  /** #1474: what the waiters still hold, in centavos. */
  handInsLeft?: number;
  /** #1474: the person may close leaving it (`pos.reopen`, a manager); else the close waits. */
  mayLeaveHandIns?: boolean;
  /** #1576: the waiters' card tips "Recibir" has not paid yet, in centavos; the close waits too. */
  tipsLeft?: number;
  /** A recount (#175): the same count, and why it is done again. */
  recount?: boolean;
  /** #175 "recontar-pin": the closer's recount is saved by another manager's PIN, not a button. */
  recountAsk?: RecountAsk | null;
  onSave: (counted: DenominationCount[], reason: string, approval?: Approval) => Promise<unknown>;
  onClose: () => void;
}) {
  const [counts, setCounts] = useState<Counts>({});
  const [reason, setReason] = useState('');
  const reasonId = useId();
  const save = useSave(() => undefined);
  const total = countTotal(counts);
  const recount = props.recount === true;
  const tipsLeft = recount ? 0 : (props.tipsLeft ?? 0);
  const cashWaiting = !recount && props.waitingHandIns === true;
  const waiting = cashWaiting || tipsLeft > 0;
  // #1474: a close that leaves a waiter's cash is a manager's (the command refuses it too);
  // #1576: so is one that leaves her card tips unpaid
  const blocked = waiting && props.mayLeaveHandIns !== true;
  const ask = recount ? (props.recountAsk ?? null) : null;
  // TM-2264: nobody with a PIN here can allow it: said first, and nothing to count in vain
  const nobody = ask !== null && ask.approvers.length === 0;
  return (
    <SaveSheet
      title={recount ? T.recountTitle : T.closeTitle}
      hint={recount ? T.recountHint : T.closeHint}
      error={props.tooBig ? T.tooBig : save.error}
      busy={save.busy}
      noSave={ask !== null}
      saveLabel={recount ? T.recountConfirm : T.closeConfirm}
      footerNote={
        <>
          {cashWaiting && (
            <p className="cash-note" data-testid="close-handins-note">
              {blocked
                ? T.handInsCloseBlocked
                : T.handInsCloseLeaves(formatCentavos(props.handInsLeft ?? 0))}
            </p>
          )}
          {tipsLeft > 0 && !(blocked && cashWaiting) && (
            <p className="cash-note" data-testid="close-tips-note">
              {blocked ? T.tipsCloseBlocked : T.tipsCloseLeaves(formatCentavos(tipsLeft))}
            </p>
          )}
          <p className="cash-total" data-testid="counted-total">
            {T.countedTotal}: <b>{formatCentavos(total)}</b>
          </p>
        </>
      }
      disabled={
        props.tooBig ||
        blocked ||
        toCounted(counts).length === 0 ||
        (recount && reason.trim() === '')
      }
      onClose={props.onClose}
      onSave={() => {
        save.run(() => props.onSave(toCounted(counts), reason));
      }}
    >
      {waiting && props.handIns}
      {/* TM-2264 (blind loop r152): who can allow it is said at the top, before any counting */}
      {ask !== null &&
        (nobody ? (
          <p className="alert alert-error" role="alert" data-testid="cash-no-approvers">
            {T.recountNoApprovers}
          </p>
        ) : (
          <p className="cash-note" role="note" data-testid="recount-pin-note">
            {ask.alone ? T.recountAloneNote : T.recountPinNote}
          </p>
        ))}
      {!nobody && (
        <ul className="cash-count">
          {DENOMINATIONS.map((denomination) => (
            <li key={denomination}>
              <label htmlFor={`count-${String(denomination)}`}>
                {formatCentavos(denomination)}
              </label>
              <div className="cash-step">
                <button
                  type="button"
                  className="pos-chip cash-step-btn"
                  aria-label={`${T.less} ${formatCentavos(denomination)}`}
                  onClick={() => {
                    setCounts({
                      ...counts,
                      [denomination]: stepCount(counts[denomination] ?? '', -1),
                    });
                  }}
                >
                  −
                </button>
                <input
                  id={`count-${String(denomination)}`}
                  className="pos-input"
                  inputMode="numeric"
                  enterKeyHint="next"
                  autoComplete="off"
                  aria-label={`${T.howMany} ${formatCentavos(denomination)}`}
                  placeholder="0"
                  value={counts[denomination] ?? ''}
                  onFocus={(event) => {
                    event.currentTarget.select();
                  }}
                  onKeyDown={(event) => {
                    // The pad moves to the next row on its own (design 6.2).
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    const next = nextDenomination(denomination);
                    if (next !== null) document.getElementById(`count-${String(next)}`)?.focus();
                  }}
                  onChange={(event) => {
                    const digits = event.target.value.replace(/\D/g, '').slice(0, 4);
                    setCounts({ ...counts, [denomination]: digits });
                  }}
                />
                <button
                  type="button"
                  className="pos-chip cash-step-btn"
                  aria-label={`${T.more} ${formatCentavos(denomination)}`}
                  onClick={() => {
                    setCounts({
                      ...counts,
                      [denomination]: stepCount(counts[denomination] ?? '', 1),
                    });
                  }}
                >
                  +
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {recount && !nobody && (
        <>
          <label htmlFor={reasonId} className="cash-label">
            {T.recountWhy}
          </label>
          <input
            id={reasonId}
            className="pos-input"
            value={reason}
            maxLength={500}
            placeholder={T.recountWhyPlaceholder}
            onChange={(event) => {
              setReason(event.target.value);
            }}
          />
        </>
      )}
      {ask !== null && !nobody && (
        <CashApproval
          authority={ask.authority}
          approvers={ask.approvers}
          typePin={ask.alone ? T.recountAloneTypePin : T.recountTypePin}
          noApprovers={T.recountNoApprovers}
          choose={ask.alone ? T.recountAloneChoose : T.recountChoose}
          formReady={toCounted(counts).length > 0 && reason.trim() !== ''}
          onApproved={async (manager, keys) => {
            // TM-2264: her own PIN, as the only one here with a PIN who may reopen
            const alone = ask.alone && manager.id === ask.approvers[0]?.id ? { alone: true } : {};
            await props.onSave(toCounted(counts), reason, { staffId: manager.id, keys, ...alone });
          }}
        />
      )}
    </SaveSheet>
  );
}

/** After the close: expected, counted and difference, and the corte as it prints. */
function Closed({
  shiftId,
  canRecount,
  held,
  block,
  manager,
  version,
  recountAsk,
  onRecount,
  onDone,
}: {
  shiftId: string;
  /** The server holds this shift for a manager (#175). */
  held: boolean;
  /** This person may count the drawer again (#175): the closer, or one who may reopen. */
  canRecount: boolean;
  /** Why the recount cannot go yet; null when the server holds the close (#1019). */
  block: RecountBlock | null | undefined;
  /** This person may reopen (#1105): the two refusals that say "ask a manager" get their own text. */
  manager: boolean;
  /** Moves when a sync changed the local data: the corte is read again, since the server's copy may hold a recount (#1019). */
  version: number;
  /** #175: set when this person closed the shift: another manager's PIN saves the recount. */
  recountAsk: RecountAsk | null;
  onRecount: (
    counted: DenominationCount[],
    reason: string,
    approval?: Approval,
  ) => Promise<unknown>;
  onDone: () => void;
}) {
  const [recounting, setRecounting] = useState(false);
  // TM-2264: the closer's recount that nobody with a PIN here may allow
  const nobody = recountAsk !== null && recountAsk.approvers.length === 0;
  const nobodyId = useId();
  const [recounts, setRecounts] = useState(0);
  const [view, setView] = useState<{
    /** #1970: "Cerró Marisol a las 19:06" on the top card; null when the shift has no close. */
    closedBy: string | null;
    lines: string[];
    expected: number;
    counted: number;
    difference: number;
    owed: ReturnType<typeof owedOf>;
    /** TM-2298: "Debes $25.50 de propinas a Ana.", or null when the drawer owes no tips. */
    tipsOwed: string | null;
    cases: Parameters<typeof CorteCases>[0];
  } | null>(null);
  const [source, setSource] = useState<Parameters<typeof printShiftReport>[1] | null>(null);
  const [printed, setPrinted] = useState<'printing' | 'copy' | null>(null);
  useEffect(() => {
    void localDb()
      .then((db) => readShiftReport(db, shiftId))
      .then((found) => {
        if (found === null) return;
        const { report, context, tables } = found;
        setSource({ shiftId, report, context, nowIso: new Date().toISOString() });
        setView({
          closedBy: closedByOf(report, context),
          // #1686: the screen's copy keeps each case's total; the groups above list them
          lines: shiftReportLines(report, context, new Date().toISOString(), false),
          expected: report.expected_cash,
          counted: report.counted_cash ?? 0,
          difference: report.difference ?? 0,
          owed: owedOf(report),
          tipsOwed: tipsOwedLine(report),
          cases: { report, context, tables },
        });
      });
  }, [shiftId, recounts, version]);
  if (view === null) return null;
  const diff = differenceOf(view.difference);
  const verdict = diff.kind === 'over' ? T.over : T.short;
  return (
    <section className="cash cash-closed" aria-labelledby="cash-title">
      <h2 id="cash-title">{T.closedTitle}</h2>
      {view.closedBy !== null && (
        <p className="cash-closed-by" data-testid="result-closed-by">
          {view.closedBy}
        </p>
      )}
      <dl className="cash-result">
        <div>
          <dt>{T.expected}</dt>
          <dd data-testid="result-expected">{formatCentavos(view.expected)}</dd>
        </div>
        <div>
          <dt>{T.counted}</dt>
          <dd data-testid="result-counted">{formatCentavos(view.counted)}</dd>
        </div>
        <div className={`cash-diff-${diff.kind}`}>
          <dt>{T.difference}</dt>
          <dd data-testid="result-difference">
            {diff.kind === 'exact' ? T.exact : `${verdict} ${formatCentavos(diff.amount)}`}
          </dd>
        </div>
      </dl>
      {view.owed !== null && (
        // #1510: "Cuadra" is the drawer's count; the waiters' cash still to receive is said here
        <p className="cash-owed" role="status" data-testid="result-owed">
          {T.resultOwed(formatCentavos(view.owed.total), view.owed.names)}
        </p>
      )}
      {view.tipsOwed !== null && (
        // TM-2298: and the tips the drawer still owes each waiter, paid at her next "Recibir"
        <p className="cash-owed" role="status" data-testid="result-tips-owed">
          {view.tipsOwed}
        </p>
      )}
      <CorteCases {...view.cases} />
      {/* TM-2151: extra payments taken into this drawer, by who took them, until taken back */}
      <DoubleChargeCorte shiftId={shiftId} />
      <h3>{T.report}</h3>
      <pre className="cash-ticket" data-testid="cash-ticket">
        {view.lines.join('\n')}
      </pre>
      {source !== null && (
        <>
          <button
            type="button"
            className="btn btn-outline btn-pos"
            onClick={() => {
              setPrinted(
                printShiftReport(printQueue, { ...source, nowIso: new Date().toISOString() }),
              );
            }}
          >
            {printed === null ? PT.button : PT.again}
          </button>
          {printed !== null && <ShiftPrintStatus shiftId={shiftId} />}
        </>
      )}
      <HeldNote held={held} />
      {canRecount && (
        <button
          type="button"
          className="btn btn-outline btn-pos"
          // TM-2264: after the server refused her own recount another manager's PIN still works
          disabled={(block !== null && block !== 'recount_refused_second') || nobody}
          aria-describedby={nobody && block == null ? nobodyId : undefined}
          onClick={() => {
            setRecounting(true);
          }}
        >
          {T.recount}
        </button>
      )}
      {/* TM-2264 (blind loop r152): why it cannot be saved, before anyone counts */}
      {canRecount && nobody && block == null && (
        <p id={nobodyId} className="cash-note" data-testid="recount-nobody">
          {T.recountNobody}
        </p>
      )}
      {canRecount && block != null && (
        <p role="status" className="cash-note" data-testid="recount-blocked">
          {block === 'shift_unsent'
            ? T.recountSending
            : S.pos.errors[manager ? MANAGER_BLOCK[block] : block]}
        </p>
      )}
      <button type="button" className="btn btn-primary btn-pos pos-submit" onClick={onDone}>
        {T.reportClose}
      </button>
      {recounting && (
        <CloseSheet
          recount
          recountAsk={recountAsk}
          tooBig={false}
          onSave={async (counted, reason, approval) => {
            await onRecount(counted, reason, approval);
            setRecounts((n) => n + 1);
            setRecounting(false);
          }}
          onClose={() => {
            setRecounting(false);
          }}
        />
      )}
    </section>
  );
}
