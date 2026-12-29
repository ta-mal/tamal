import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { PinSession, PosStaff } from '@tamal/api-client';
import { isUsdRate } from '@tamal/money';
import { applyDollarRate, readDollarSettings, saveOutcome } from '../../../local/dollarRate';
import { businessToday } from '../../../local/orderDocs';
import { onServerClock } from '../../../local/serverClock';
import { localDb, useSyncState } from '../../../local/store';
import { localWrites } from '../../../local/writes';
import type { Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { newPinSession } from '../../../pin/pinSession';
import { DOLLARS, rateText } from '../../../stringsDollars';
import { Sheet } from '../floor/FloorSheet';
import { dollarRateOn } from '../pay/dollars';
import { usePosContext } from '../PosContext';
import { CashApproval } from './CashApproval';
import { useServerNow } from './ShiftHead';

/**
 * TM-2105 (proposed, recommended default "dolares"; design 08 section 6.2): Caja's one row
 * "Tipo de cambio del dólar": "Sin fijar · Fijar" until set, then "Dólar hoy $17.25 · Cambiar"
 * and "Quitar". Fijar opens a pad ("¿Cuántos pesos por dólar?"); a manager's own Caja saves with
 * Guardar (Caja, Fijar, type, Guardar), anyone else's asks a manager's PIN and the last digit
 * saves. The server checks who may, so it needs the network: offline the sheet says so and saves
 * nothing. The rate is the location's for its business day.
 */

/** A rate typed: a decimal string the contract carries ("17,25" read as "17.25"), else null. */
export function rateTyped(text: string): string | null {
  const clean = text.trim().replace(',', '.');
  return isUsdRate(clean) ? clean : null;
}

export function DollarRateLine({
  rate,
  onOpen,
}: {
  /** Today's rate, or null when none is set. */
  rate: string | null;
  onOpen: (clearing: boolean) => void;
}) {
  return (
    <div className="cash-now cash-dollar" data-testid="cash-dollar-rate">
      <p className="cash-now-figure">
        <span>{DOLLARS.rateTitle}</span>
        <strong>
          {rate === null ? DOLLARS.rateNone : DOLLARS.rateToday(`$${rateText(rate)}`)}
        </strong>
      </p>
      <button
        type="button"
        className="btn btn-outline btn-pos"
        onClick={() => {
          onOpen(false);
        }}
      >
        {rate === null ? DOLLARS.set : DOLLARS.change}
      </button>
      {rate !== null && (
        <button
          type="button"
          className="btn btn-outline btn-pos"
          onClick={() => {
            onOpen(true);
          }}
        >
          {DOLLARS.clear}
        </button>
      )}
    </div>
  );
}

interface SheetProps {
  current: string | null;
  /** Quitar: dollars off for the rest of the day; no rate to type. */
  clearing: boolean;
  /** The person may reopen: her own session saves it, with no PIN. */
  manager: boolean;
  authority: Authority;
  /** Saves (null: off); `manager`: the PIN of who allowed it. Answers what went wrong, or null. */
  onSave: (
    rate: string | null,
    manager?: { who: PosStaff; keys: PinKeys },
  ) => Promise<string | null>;
  onClose: () => void;
}

export function DollarRateSheet({
  current,
  clearing,
  manager,
  authority,
  onSave,
  onClose,
}: SheetProps) {
  const [typed, setTyped] = useState(current === null || clearing ? '' : rateText(current));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const fieldId = useId();
  const rate = clearing ? null : rateTyped(typed);
  const ready = clearing || rate !== null;
  const save = async (allowedBy?: { who: PosStaff; keys: PinKeys }) => {
    if (!ready || inFlight.current) {
      if (!ready) setError(DOLLARS.rateBad);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    const failed = await onSave(rate, allowedBy);
    inFlight.current = false;
    setBusy(false);
    if (failed === null) onClose();
    else setError(failed);
  };
  return (
    <Sheet
      title={DOLLARS.padTitle}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
            {DOLLARS.cancel}
          </button>
          {manager && (
            <button
              type="button"
              className="btn btn-primary btn-pos pos-submit"
              disabled={busy || !ready}
              onClick={() => void save()}
            >
              {clearing ? DOLLARS.clear : DOLLARS.save}
            </button>
          )}
        </>
      }
    >
      <div className="cash-form">
        {!clearing && (
          <>
            <label htmlFor={fieldId} className="cash-label">
              {DOLLARS.padAsk}
            </label>
            <div className="pos-money">
              <span aria-hidden="true">$</span>
              <input
                id={fieldId}
                className="pos-input"
                inputMode="decimal"
                autoComplete="off"
                placeholder="17.25"
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setError(null);
                }}
              />
            </div>
            <p className="cash-note">{DOLLARS.padHint}</p>
          </>
        )}
        {clearing && <p className="cash-note">{DOLLARS.clearAsk}</p>}
        {!manager && (
          <CashApproval
            authority={authority}
            approvers={authority.reopeners}
            formReady={ready}
            typePin={() => (clearing ? DOLLARS.clearPin : DOLLARS.managerPin)}
            onApproved={async (who, keys) => {
              await save({ who, keys });
            }}
          />
        )}
        {error !== null && (
          <p
            className="alert alert-error pos-pay-error"
            role="alert"
            data-testid="dollar-rate-error"
          >
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

type DayRule = { timezone: string; business_day_cutoff: string } | null;

/**
 * Today's dollar rate as the tablet's settings hold it (the location's business day on the
 * server's clock), or null: none set today, or turned off. Read again on every sync and write.
 */
export function useDollarRateToday(location: DayRule): string | null {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const serverNow = useServerNow();
  const [settings, setSettings] = useState<Awaited<ReturnType<typeof readDollarSettings>>>(null);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readDollarSettings)
      .then(
        (found) => {
          if (!stopped) setSettings(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [changes, writes]);
  if (location === null) return null;
  const today = businessToday(location, new Date(onServerClock(serverNow)).toISOString());
  return today === null ? null : dollarRateOn(settings, today);
}

/** The row in Caja, reading the tablet's settings and saving through the server. */
export function DollarRateRow({ location }: { location: DayRule }) {
  const pos = usePosContext();
  const rate = useDollarRateToday(location);
  const [open, setOpen] = useState<{ clearing: boolean } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (pos === null || location === null || pos.setDollarRate === undefined) return null;
  const call = pos.setDollarRate;
  const manager = pos.permissions.includes('pos.reopen');
  const onSave = async (
    next: string | null,
    allowedBy?: { who: PosStaff; keys: PinKeys },
  ): Promise<string | null> => {
    try {
      let session: PinSession | undefined;
      if (allowedBy !== undefined) {
        // the key is the manager's for this one proof; `newPinSession` zeroes it
        session = await newPinSession(allowedBy.keys, allowedBy.who.id, pos.deviceId, Date.now());
      }
      const answer = await call(next, session);
      await applyDollarRate(await localDb(), answer);
      setDone(answer.rate == null ? DOLLARS.cleared : DOLLARS.saved(answer.rate));
      return null;
    } catch (error) {
      const outcome = saveOutcome(error);
      return outcome === 'offline'
        ? DOLLARS.offline
        : outcome === 'refused'
          ? DOLLARS.refused
          : DOLLARS.failed;
    }
  };
  return (
    <>
      <DollarRateLine
        rate={rate}
        onOpen={(clearing) => {
          setDone(null);
          setOpen({ clearing });
        }}
      />
      {done !== null && (
        <p className="cash-note" role="status" data-testid="dollar-rate-saved">
          {done}
        </p>
      )}
      {open !== null && (
        <DollarRateSheet
          current={rate}
          clearing={open.clearing}
          manager={manager}
          authority={pos.authority}
          onSave={onSave}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </>
  );
}
