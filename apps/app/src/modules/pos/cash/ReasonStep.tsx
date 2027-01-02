import type { DenominationCount } from '@tamal/api-client';
import { countedCash } from '@tamal/money';
import { type ReactNode, useId, useRef, useState } from 'react';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { messageOf } from '../useOrderActions';
import { differenceOf } from './count';
import {
  clearLockedCount,
  composeNote,
  lockCount,
  lockedCount,
  planClose,
  REASON_CHIPS,
  type ReasonChoice,
  reasonProblem,
} from './closeReason';

const T = S.pos.cash;

/**
 * #1998 (proposed, recommended default "falta-motivo"): the step between the count and the close
 * when the count differs from what the drawer should hold. It shows the figures the corte will
 * show, asks why (chips and a note) and closes with the reason as `ShiftClose.note`. The count
 * cannot be edited from here: it was blind only until the figures were shown.
 */
export function ReasonStep(props: {
  counted: readonly DenominationCount[];
  expected: number;
  /** Where the form starts (tests only). */
  start?: ReasonChoice;
  onConfirm: (note: string | null) => Promise<unknown>;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState<ReasonChoice>(props.start ?? { chip: null, text: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const noteId = useId();
  const counted = countedCash(props.counted);
  const difference = counted - props.expected;
  const diff = differenceOf(difference);
  const problem = reasonProblem(difference, choice);
  const required = reasonProblem(difference, { chip: null, text: '' }) === 'chip';
  const save = () => {
    if (inFlight.current || problem !== null) return;
    inFlight.current = true;
    setBusy(true);
    props.onConfirm(composeNote(choice)).then(undefined, (failure: unknown) => {
      setError(messageOf(failure));
      setBusy(false);
      inFlight.current = false;
    });
  };
  return (
    <Sheet
      title={T.reasonTitle}
      onClose={props.onClose}
      footer={
        <>
          {problem !== null && (
            <p className="cash-note" role="status" data-testid="close-reason-problem">
              {problem === 'chip' ? T.reasonNeedChip : T.reasonNeedText}
            </p>
          )}
          <button type="button" className="btn btn-outline btn-pos" onClick={props.onClose}>
            {T.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-pos pos-submit"
            disabled={busy || problem !== null}
            onClick={save}
          >
            {T.reasonConfirm}
          </button>
        </>
      }
    >
      <div className="cash-form" data-testid="close-reason">
        <dl className="cash-result">
          <div>
            <dt>{T.expected}</dt>
            <dd data-testid="reason-expected">{formatCentavos(props.expected)}</dd>
          </div>
          <div>
            <dt>{T.counted}</dt>
            <dd data-testid="reason-counted">{formatCentavos(counted)}</dd>
          </div>
          <div className={`cash-diff-${diff.kind}`}>
            <dt>{T.difference}</dt>
            <dd data-testid="reason-difference">
              {diff.kind === 'exact'
                ? T.exact
                : `${diff.kind === 'over' ? T.over : T.short} ${formatCentavos(diff.amount)}`}
            </dd>
          </div>
        </dl>
        <p className="cash-label">{T.reasonAsk}</p>
        <div className="cash-reason-chips">
          {REASON_CHIPS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              className="pos-chip"
              aria-pressed={choice.chip === chip.id}
              onClick={() => {
                setChoice({ ...choice, chip: choice.chip === chip.id ? null : chip.id });
              }}
            >
              {chip.label}
            </button>
          ))}
        </div>
        <label htmlFor={noteId} className="cash-label">
          {required || choice.chip === 'other'
            ? T.reasonNote
            : `${T.reasonNote} ${T.reasonOptional}`}
        </label>
        <input
          id={noteId}
          className="pos-input"
          autoComplete="off"
          maxLength={500}
          value={choice.text}
          onChange={(event) => {
            setChoice({ ...choice, text: event.target.value });
          }}
        />
        {error !== null && (
          <p className="alert alert-error pos-pay-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/**
 * The close's count sheet and, when the count differs, the reason step after it. `count` draws the
 * count sheet and calls `done` with the count: an exact one closes at once with no note (as before,
 * no extra tap); any other locks the count (by shift) and opens the reason step.
 */
export function CloseStep(props: {
  shiftId: string;
  /** What the drawer should hold; null when the sum is too big to count (the close is refused). */
  expected: number | null;
  count: (done: (counted: DenominationCount[]) => Promise<void>) => ReactNode;
  onSave: (counted: readonly DenominationCount[], note: string | null) => Promise<unknown>;
  onClose: () => void;
}) {
  // TODO: #2017 a lock left waiting while the drawer takes cash closes against the newer sum
  const [locked, setLocked] = useState(() => lockedCount(props.shiftId));
  const { expected } = props;
  if (locked !== null && expected !== null) {
    return (
      <ReasonStep
        counted={locked}
        expected={expected}
        onConfirm={async (note) => {
          await props.onSave(locked, note);
          clearLockedCount(props.shiftId);
        }}
        onClose={props.onClose}
      />
    );
  }
  return props.count(async (counted) => {
    if (planClose(counted, expected).kind === 'close') {
      await props.onSave(counted, null);
      clearLockedCount(props.shiftId);
      return;
    }
    lockCount(props.shiftId, counted);
    setLocked(counted);
  });
}
