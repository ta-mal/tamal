import { hasPermission, type Order, type Payment } from '@tamal/api-client';
import { useEffect, useId, useMemo, useState } from 'react';
import { PosError, useOrderCommands } from '../../../local/orderStore';
import { readPaymentShift, readTipPresets } from '../../../local/queries';
import { localDb } from '../../../local/store';
import type { TipAfterCommandInput } from '../../../local/tipAfterCommand';
import type { TipAfterMethod } from '../../../local/tipAfterDocs';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { usePosContext } from '../PosContext';
import { messageOf } from '../useOrderActions';
import '../orderSheet.css';
import '../pay.css';
import { paymentLabel } from './PaymentsStrip';
import {
  DEFAULT_TIP_PRESETS,
  firstMethod,
  onceAtATime,
  readTipAfter,
  type TipAfterForm,
  tipFrom,
} from './tipAfterForm';

const T = S.pos.tipAfter;
const METHODS: readonly TipAfterMethod[] = ['card', 'cash'];

interface Props {
  order: Order;
  /** The payment the button was on: its check, its method and terminal are the defaults. */
  payment: Payment;
  /** Cobrar's percents (`settings.tip_presets_pct`). */
  presets: readonly string[];
  /** The person holds `pos.discount`: a tip over 30 % is theirs to allow. */
  mayAllowBigTip: boolean;
  /** False: no shift is open on this tablet (the tip has no drawer to go into). */
  shiftOpen: boolean | null;
  /** Saves the tip; rejects with what the person is told. */
  onCharge: (input: TipAfterCommandInput) => Promise<void>;
  onClose: () => void;
  /** Told the tip once it is saved, before the sheet closes. */
  onDone?: ((tip: number) => void) | undefined;
  /** The fields to start with (a chip already picked); tests only. */
  initial?: Partial<TipAfterForm> | undefined;
}

/**
 * #2043 (proposed, recommended default, waiter loop r106): "Agregar propina" on a closed bill.
 * The guest remembers the tip after the card was charged: Agregar propina, 10 %, Cobrar propina
 * (the method already picked) = 3 taps, where reopening and charging again took about 19 and two
 * manager PINs. The bill stays closed; the tip is one more payment of only the tip. Lowering or
 * taking off a tip stays a manager's (Reabrir, Revertir).
 */
export function TipAfterSheet({
  order,
  payment,
  presets,
  mayAllowBigTip,
  shiftOpen,
  onCharge,
  onClose,
  onDone,
  initial,
}: Props) {
  const formId = useId();
  const [form, setForm] = useState<TipAfterForm>({
    choice: '',
    otherText: '',
    method: firstMethod(payment),
    ...initial,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = order.checks.find((each) => each.id === payment.check_id);
  const total = check?.totals.total ?? 0;
  const draft = readTipAfter(form, order, payment.check_id, mayAllowBigTip, shiftOpen);
  const set = (patch: Partial<TipAfterForm>) => {
    setForm((before) => ({ ...before, ...patch }));
    setError(null);
  };
  const charge = useMemo(
    () =>
      onceAtATime(async (input: TipAfterCommandInput) => {
        setBusy(true);
        setError(null);
        try {
          await onCharge(input);
          onDone?.(input.tip);
          onClose();
        } catch (failure) {
          setError(messageOf(failure));
        } finally {
          setBusy(false);
        }
      }),
    [onCharge, onDone, onClose],
  );
  const submit = () => {
    if (!draft.ok) return;
    void charge({
      checkId: payment.check_id,
      method: form.method,
      tip: draft.tip,
      // #1399: the terminal the charge went through, when the tip goes on a card again
      ...(form.method === 'card' && payment.method === 'card' && payment.terminal_id != null
        ? { terminalId: payment.terminal_id }
        : {}),
    });
  };
  const standing = payment.tip ?? 0;
  // TODO: #2082 a manager's PIN on this sheet for a tip over 30 % (today the note sends to Reabrir).
  const why = draft.ok
    ? null
    : draft.problem === 'no_shift'
      ? T.noShift
      : draft.problem === 'big'
        ? T.bigTip
        : draft.problem === 'over'
          ? T.over(formatCentavos(draft.room ?? 0))
          : null;
  return (
    <Sheet
      title={T.title}
      subtitle={T.subtitle(order.folio)}
      onClose={onClose}
      footer={
        <button
          type="button"
          className="btn btn-primary btn-pos pos-submit"
          data-testid="tip-after-charge"
          disabled={!draft.ok || busy}
          onClick={submit}
        >
          {draft.tip === null ? T.pick : T.charge(formatCentavos(draft.tip))}
        </button>
      }
    >
      <div className="pos-item-form" data-testid="tip-after-sheet">
        <p className="notice" data-testid="tip-after-charged">
          {T.charged(paymentLabel(payment), standing > 0 ? formatCentavos(standing) : null)}
        </p>
        <div className="pos-group pos-pay-tip pos-pay-lean" role="group" aria-label={T.title}>
          <div className="pos-label">
            <span>{T.tips(formatCentavos(total))}</span>
          </div>
          <div className="pos-quick">
            {(presets.length > 0 ? presets : DEFAULT_TIP_PRESETS).map((percent) => (
              <button
                key={percent}
                type="button"
                className="pos-chip"
                aria-pressed={form.choice === percent}
                onClick={() => {
                  set({ choice: percent });
                }}
              >
                {`${Number(percent)}%`}
                <small>{formatCentavos(tipFrom({ ...form, choice: percent }, total) ?? 0)}</small>
              </button>
            ))}
            <button
              type="button"
              className="pos-chip"
              aria-pressed={form.choice === 'other'}
              onClick={() => {
                set({ choice: 'other' });
              }}
            >
              {S.pos.pay.otherTip}
            </button>
          </div>
          {form.choice === 'other' && (
            <span className="pos-money">
              <span aria-hidden="true">$</span>
              <input
                className="pos-input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                autoFocus
                aria-label={S.pos.pay.tipAmount}
                value={form.otherText}
                onChange={(event) => {
                  set({ otherText: event.target.value });
                }}
              />
            </span>
          )}
        </div>
        <div className="pos-group pos-pay-lean" role="radiogroup" aria-label={T.method}>
          <div className="pos-label">
            <span>{T.method}</span>
          </div>
          <div className="pos-methods">
            {METHODS.map((method) => (
              <label key={method} className="pos-method">
                <input
                  type="radio"
                  name={`${formId}-method`}
                  checked={form.method === method}
                  onChange={() => {
                    set({ method });
                  }}
                />
                <span>{S.pos.pay.methodNames[method]}</span>
              </label>
            ))}
          </div>
        </div>
        {form.method === 'card' && <p className="pos-paid-note">{T.cardFirst}</p>}
        {(why !== null || error !== null) && (
          <p className="pos-ticket-error" role="alert" data-testid="tip-after-why">
            {error ?? why}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/** Whether a shift is open for this tablet's payments (as Cobrar reads it); null until read. */
export function usePaymentShiftOpen(deviceId: string | null, again: unknown): boolean | null {
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    if (deviceId === null) return undefined;
    let stopped = false;
    void localDb()
      .then((db) => readPaymentShift(db, deviceId))
      .then(
        (shift) => {
          if (!stopped) setOpen(shift !== null);
        },
        // A shift that cannot be read never blocks: the command says so if there is none.
        () => {
          if (!stopped) setOpen(null);
        },
      );
    return () => {
      stopped = true;
    };
  }, [deviceId, again]);
  return open;
}

/** Cobrar's tip percents (`settings.tip_presets_pct`), read once. */
function useTipPresets(): readonly string[] {
  const [presets, setPresets] = useState<readonly string[]>([]);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readTipPresets)
      .then(
        (found) => {
          if (!stopped) setPresets(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, []);
  return presets;
}

/** The sheet wired to the tablet: its commands, the person's rights and Cobrar's percents. */
export function TipAfterPanel({
  order,
  payment,
  shiftOpen,
  onClose,
  onDone,
}: Pick<Props, 'order' | 'payment' | 'shiftOpen' | 'onClose' | 'onDone'>) {
  const commands = useOrderCommands();
  const pos = usePosContext();
  const presets = useTipPresets();
  return (
    <TipAfterSheet
      order={order}
      payment={payment}
      presets={presets}
      mayAllowBigTip={pos !== null && hasPermission(pos.permissions, 'pos.discount')}
      shiftOpen={shiftOpen}
      onClose={onClose}
      onDone={onDone}
      onCharge={async (input) => {
        if (commands === null) throw new PosError('not_found', 'the tablet has no orders');
        await commands.tipAfter(order.id, input);
      }}
    />
  );
}
