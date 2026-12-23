import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiClient, isApiError, type PairingCodeInfo } from '@tamal/api-client';
import { APP_VERSION, makeApi } from '../api';
import {
  lookUp,
  newAttempt,
  pair,
  type PairingApi,
  type PairingAttempt,
  type Waits,
} from '../device/pairing';
import { isTypedCode } from '../device/pairingLink';
import { refreshStaff } from '../device/sync';
import type { Paired, Secrets, Tablet } from '../device/tablet';
import { S } from '../strings';
import { Shell, Spinner } from '../ui/Shell';
import { StatusPanel } from '../ui/StatusPanel';

interface Props {
  code: string;
  tablet: Tablet;
  onPaired: (device: { paired: Paired; secrets: Secrets }) => void;
  onScanAgain: () => void;
  onCancel: () => void;
}

type Step =
  | { k: 'looking' }
  | { k: 'confirm'; info: PairingCodeInfo }
  | { k: 'pairing' }
  | { k: 'downloading' }
  /** `again`: the same request can be sent again (no answer came); else a new QR is needed. */
  | { k: 'error'; title: string; message: string; again: boolean };

function pairingApi(api: ApiClient): PairingApi {
  return {
    lookup: (code) => api.call('lookUpPairingCode', { body: { code } }),
    pair: (body) => api.call('pairDevice', { body }),
  };
}

/** A wait cut short because the screen left. */
class Left extends Error {}

/** The tablet's own storage (IndexedDB) failed: not a network problem, and not the server's. */
class StorageFailed extends Error {}

/** Runs a storage step; its failure becomes `StorageFailed`, so the screen can say so. */
async function inStorage<T>(step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch {
    throw new StorageFailed();
  }
}

type Failure = Omit<Extract<Step, { k: 'error' }>, 'k'>;

/** What a failed lookup or pairing says: the server's words, under a headline of ours. */
function failureOf(error: unknown, typed: boolean): Failure {
  const t = typed ? { ...S.pairing.titles, ...S.pairing.titlesTyped } : S.pairing.titles;
  if (error instanceof StorageFailed) {
    return { title: t.storage, message: S.pairing.storage, again: true };
  }
  if (!isApiError(error) || error.unreachable) {
    return { title: t.offline, message: S.pairing.offline, again: true };
  }
  switch (error.code) {
    case 'rate_limited':
      return { title: t.tooMany, message: error.messageEs, again: true };
    case 'unavailable':
      return { title: t.busy, message: error.messageEs, again: true };
    case 'pairing_code_used':
      return { title: t.used, message: error.messageEs, again: false };
    case 'pairing_code_expired':
      return { title: t.expired, message: error.messageEs, again: false };
    case 'pairing_code_invalid':
      return { title: t.invalid, message: error.messageEs, again: false };
    default:
      return { title: t.other, message: error.messageEs, again: false };
  }
}

const minutesLeft = (iso: string) =>
  Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 60_000));

/** Looks the code up, asks to confirm, pairs, and downloads the people of the location. */
export function PairScreen({ code, tablet, onPaired, onScanAgain, onCancel }: Props) {
  const typed = isTypedCode(code);
  const [step, setStep] = useState<Step>({ k: 'looking' });
  const [busy, setBusy] = useState(0);
  const attempt = useRef<PairingAttempt | null>(null);
  const api = useRef(makeApi({}));
  /** The latest `go`, for the lookup (it may repeat a kept attempt). */
  const goRef = useRef<() => Promise<void>>(() => Promise.resolve());
  /** False once the screen is gone (Cancelar during a wait): a wait still running stops. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const waits: Waits = {
    onWait: (seconds) => {
      setBusy(seconds);
    },
    sleep: async (ms) => {
      for (let left = ms; left > 0; left -= 1000) {
        if (!here.current) throw new Left();
        setBusy(Math.ceil(left / 1000));
        await new Promise((r) => setTimeout(r, Math.min(1000, left)));
      }
      if (!here.current) throw new Left();
      setBusy(0);
    },
  };
  const waitsRef = useRef(waits);
  waitsRef.current = waits;

  /** `alive` turns false when the screen leaves: a lookup still waiting stops, and says nothing. */
  const look = useCallback(
    async (alive: () => boolean) => {
      setStep({ k: 'looking' });
      const waitsWhileAlive: Waits = {
        onWait: (seconds) => {
          if (alive()) waitsRef.current.onWait(seconds);
        },
        sleep: async (ms) => {
          if (alive()) await waitsRef.current.sleep(ms);
          if (!alive()) throw new Left();
        },
      };
      try {
        const info = await lookUp(pairingApi(api.current), code, waitsWhileAlive);
        if (alive()) setStep({ k: 'confirm', info });
      } catch (error) {
        if (!alive() || error instanceof Left) return;
        // "Used" may mean used by this tablet, whose answer was lost: repeat that request.
        if (isApiError(error) && error.code === 'pairing_code_used') {
          try {
            const kept = await inStorage(tablet.attemptFor(code));
            if (!alive()) return;
            if (kept !== null) {
              attempt.current = kept;
              void goRef.current();
              return;
            }
          } catch (storage) {
            if (!alive()) return;
            setStep({ k: 'error', ...failureOf(storage, typed) });
            return;
          }
        }
        setStep({ k: 'error', ...failureOf(error, typed) });
      }
    },
    [code, tablet, typed],
  );

  useEffect(() => {
    const run = { alive: true };
    void look(() => run.alive);
    return () => {
      run.alive = false;
    };
  }, [look]);

  async function go() {
    setStep({ k: 'pairing' });
    // The same QR scanned again after a reload repeats the request that may have paired.
    try {
      attempt.current ??= await inStorage(
        (async () =>
          (await tablet.attemptFor(code)) ?? newAttempt(code, await tablet.lastDeviceId()))(),
      );
      await inStorage(tablet.saveAttempt(attempt.current));
      const done = await pair(
        pairingApi(api.current),
        attempt.current,
        APP_VERSION,
        waitsRef.current,
        async (next) => {
          attempt.current = next;
          await inStorage(tablet.saveAttempt(next));
        },
      );
      // Left during the last wait: nothing is saved; the kept attempt repeats on the next scan.
      if (!here.current) return;
      attempt.current = done.attempt;
      const device = await inStorage(tablet.savePairing(done.answer));
      setStep({ k: 'downloading' });
      const withToken = makeApi({ device: () => device.secrets.token });
      // No network now: the lock screen takes the people at its next try.
      await refreshStaff(withToken, tablet, device.paired);
      onPaired(device);
    } catch (error) {
      if (error instanceof Left || !here.current) return;
      setStep({ k: 'error', ...failureOf(error, typed) });
    }
  }
  goRef.current = go;

  if (step.k === 'error') {
    return (
      <Shell center>
        <StatusPanel title={step.title} lead={step.message} tone="error">
          {step.again ? (
            <button
              type="button"
              className="btn btn-primary btn-pos"
              onClick={() => void (attempt.current === null ? look(() => true) : go())}
            >
              {S.pairing.again}
            </button>
          ) : null}
          <button
            type="button"
            className={step.again ? 'btn btn-outline btn-pos' : 'btn btn-primary btn-pos'}
            onClick={onScanAgain}
          >
            {typed ? S.pairing.otherTyped : S.pairing.otherQr}
          </button>
        </StatusPanel>
      </Shell>
    );
  }

  return (
    <Shell center>
      <section className="pair stack narrow" aria-live="polite" aria-busy={step.k !== 'confirm'}>
        {step.k === 'confirm' ? (
          <div className="card stack">
            <p className="label">{S.confirm.label}</p>
            <h1 className="title place">
              {S.confirm.place(step.info.tenant.name, step.info.location.name)}
            </h1>
            <p>
              {(typed ? S.confirm.expiresTyped : S.confirm.expires)(
                minutesLeft(step.info.expires_at),
              )}
            </p>
            <div className="row">
              <button type="button" className="btn btn-primary btn-pos" onClick={() => void go()}>
                {S.confirm.pair}
              </button>
              <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
                {S.confirm.cancel}
              </button>
            </div>
          </div>
        ) : (
          <div className="card progress">
            <Spinner />
            <p>
              {busy > 0
                ? S.pairing.busy(busy)
                : step.k === 'looking'
                  ? typed
                    ? S.confirm.lookingTyped
                    : S.confirm.looking
                  : step.k === 'pairing'
                    ? S.pairing.pairing
                    : S.pairing.downloading}
            </p>
            {busy > 0 && (
              <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
                {S.confirm.cancel}
              </button>
            )}
          </div>
        )}
      </section>
    </Shell>
  );
}
