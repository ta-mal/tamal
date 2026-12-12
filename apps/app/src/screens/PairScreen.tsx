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
import { refreshStaff } from '../device/sync';
import type { Paired, Secrets, Tablet } from '../device/tablet';
import { S } from '../strings';
import { Shell, Spinner } from '../ui/Shell';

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
  | { k: 'error'; message: string; again: boolean };

function pairingApi(api: ApiClient): PairingApi {
  return {
    lookup: (code) => api.call('lookUpPairingCode', { body: { code } }),
    pair: (body) => api.call('pairDevice', { body }),
  };
}

function messageOf(error: unknown): { message: string; again: boolean } {
  if (isApiError(error) && error.unreachable) return { message: S.pairing.offline, again: true };
  if (isApiError(error) && (error.code === 'rate_limited' || error.code === 'unavailable')) {
    return { message: error.messageEs, again: true };
  }
  return { message: isApiError(error) ? error.messageEs : S.pairing.offline, again: false };
}

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

/** Looks the code up, asks to confirm, pairs, and downloads the people of the location. */
export function PairScreen({ code, tablet, onPaired, onScanAgain, onCancel }: Props) {
  const [step, setStep] = useState<Step>({ k: 'looking' });
  const [busy, setBusy] = useState(0);
  const attempt = useRef<PairingAttempt | null>(null);
  const api = useRef(makeApi({}));

  const waits: Waits = {
    onWait: (seconds) => {
      setBusy(seconds);
    },
    sleep: async (ms) => {
      for (let left = ms; left > 0; left -= 1000) {
        setBusy(Math.ceil(left / 1000));
        await new Promise((r) => setTimeout(r, Math.min(1000, left)));
      }
      setBusy(0);
    },
  };
  const waitsRef = useRef(waits);
  waitsRef.current = waits;

  const look = useCallback(async () => {
    setStep({ k: 'looking' });
    try {
      const info = await lookUp(pairingApi(api.current), code, waitsRef.current);
      setStep({ k: 'confirm', info });
    } catch (error) {
      setStep({ k: 'error', ...messageOf(error) });
    }
  }, [code]);

  useEffect(() => {
    void look();
  }, [look]);

  async function go() {
    setStep({ k: 'pairing' });
    attempt.current ??= newAttempt(code, await tablet.lastDeviceId());
    try {
      const done = await pair(
        pairingApi(api.current),
        attempt.current,
        APP_VERSION,
        waitsRef.current,
      );
      attempt.current = done.attempt;
      const device = await tablet.savePairing(done.answer);
      setStep({ k: 'downloading' });
      const withToken = makeApi({ device: () => device.secrets.token });
      // No network now: the lock screen takes the people at its next try.
      await refreshStaff(withToken, tablet, device.paired);
      onPaired(device);
    } catch (error) {
      setStep({ k: 'error', ...messageOf(error) });
    }
  }

  return (
    <Shell center>
      <section
        className="pair stack narrow"
        aria-live="polite"
        aria-busy={step.k !== 'confirm' && step.k !== 'error'}
      >
        {step.k === 'confirm' ? (
          <div className="card stack">
            <h1 className="title">{S.confirm.title}</h1>
            <p className="place">
              {S.confirm.place(step.info.tenant.name, step.info.location.name)}
            </p>
            <p className="hint">{S.confirm.expires(time(step.info.expires_at))}</p>
            <div className="row">
              <button type="button" className="btn btn-primary btn-pos" onClick={() => void go()}>
                {S.confirm.pair}
              </button>
              <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
                {S.confirm.cancel}
              </button>
            </div>
          </div>
        ) : step.k === 'error' ? (
          <div className="card stack">
            <p className="notice notice-error" role="alert">
              {step.message}
            </p>
            <div className="row">
              {step.again ? (
                <button
                  type="button"
                  className="btn btn-primary btn-pos"
                  onClick={() => void (attempt.current === null ? look() : go())}
                >
                  {S.pairing.again}
                </button>
              ) : null}
              <button
                type="button"
                className={step.again ? 'btn btn-outline btn-pos' : 'btn btn-primary btn-pos'}
                onClick={onScanAgain}
              >
                {S.pairing.otherQr}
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
                  ? S.confirm.looking
                  : step.k === 'pairing'
                    ? S.pairing.pairing
                    : S.pairing.downloading}
            </p>
          </div>
        )}
      </section>
    </Shell>
  );
}
