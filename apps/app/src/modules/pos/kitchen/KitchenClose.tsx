import type { KitchenState } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { type KitchenAsk, kitchenRefusal, setKitchen } from '../../../local/kitchenCloseDb';
import { onServerClock } from '../../../local/serverClock';
import { localDb } from '../../../local/store';
import { useKitchenClose } from '../../../local/useKitchenClose';
import { clockOf } from '../order/clock';
import { Sheet } from '../floor/FloorSheet';
import { usePosContext } from '../PosContext';
import { KC, kitchenBar, LAST_CALL_DEFAULT, LAST_CALL_MINUTES } from './closeStrings';
import '../orderSheet.css';
import './kitchenClose.css';

/** "Deshacer" stays this long after "Última llamada", like the one after "Listo". */
const UNDO_MS = 5_000;

/**
 * #1837 (proposed, recommended default "ultima-llamada"): Cocina's last call and close, for the
 * person whose PIN session holds `pos.sold_out` (the same people as "Agotar", in their own PIN
 * session, so no manager's PIN). While the kitchen is open: the chip **Última llamada** (1 tap,
 * 15 minutes) and then "Última llamada: la cocina cierra a las 22:45." with **Deshacer** for 5 s.
 * In last call a banner with **Cerrar cocina**, **Cambiar hora** and **Reabrir cocina**; closed,
 * "Cocina cerrada" with **Reabrir cocina**. Every change goes to the server at once (no offline
 * queue): a refusal says so and leaves the screen as it stands. Anyone else on Cocina sees the
 * banner's words only.
 */
export function KitchenClose() {
  const pos = usePosContext();
  const kitchen = useKitchenClose();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    if (undo === null) return;
    const timer = window.setTimeout(() => {
      setUndo(null);
    }, UNDO_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [undo]);

  const session = pos?.pinSession;
  const call = pos?.setKitchen;
  const allowed =
    pos !== null &&
    session !== undefined &&
    call !== undefined &&
    pos.permissions.includes('pos.sold_out');
  const bar = kitchenBar(kitchen.doc, kitchen.serverNowMs, kitchen.timeZone);
  if (!allowed && bar === null) return null;

  /** Sends the change; true once the server answered (what stands is then on the screen). */
  async function change(ask: KitchenAsk): Promise<{ closesAt: string | null } | null> {
    if (session === undefined || call === undefined) return null;
    setBusy(true);
    setError(null);
    try {
      const answer = await setKitchen(
        await localDb(),
        call,
        ask,
        session,
        onServerClock(Date.now()),
      );
      return { closesAt: answer.closes_at ?? null };
    } catch (failure) {
      setError(refusalText(ask.state, failure));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function lastCall(minutes: number) {
    const done = await change({ state: 'last_call', minutes });
    if (done === null) return;
    setPicking(false);
    if (kitchen.now.state === 'open' && done.closesAt !== null) {
      setUndo(KC.lastCallDone(clockOf(done.closesAt, kitchen.timeZone)));
    }
  }

  return (
    <>
      {allowed && bar === null && (
        <button
          type="button"
          className="cocina-station cocina-last-call-chip"
          aria-label={KC.lastCallLabel}
          data-testid="cocina-last-call-chip"
          disabled={busy}
          aria-busy={busy}
          onClick={() => {
            void lastCall(LAST_CALL_DEFAULT);
          }}
        >
          {KC.lastCall}
        </button>
      )}
      {bar !== null && (
        <div
          className="cocina-close-banner"
          data-tone={bar.tone}
          data-testid="cocina-close-banner"
          role="status"
        >
          <strong className="cocina-close-text">{bar.text}</strong>
          {allowed && (
            <span className="cocina-close-actions">
              {bar.tone === 'last_call' && (
                <>
                  <button
                    type="button"
                    className="cocina-close-button is-strong"
                    disabled={busy}
                    onClick={() => {
                      setUndo(null);
                      void change({ state: 'closed' });
                    }}
                  >
                    {KC.close}
                  </button>
                  <button
                    type="button"
                    className="cocina-close-button"
                    disabled={busy}
                    onClick={() => {
                      setPicking(true);
                    }}
                  >
                    {KC.changeTime}
                  </button>
                </>
              )}
              <button
                type="button"
                className="cocina-close-button"
                disabled={busy}
                onClick={() => {
                  setUndo(null);
                  void change({ state: 'open' });
                }}
              >
                {KC.reopen}
              </button>
            </span>
          )}
        </div>
      )}
      {undo !== null && bar?.tone === 'last_call' && (
        <p className="cocina-undo" role="status" data-testid="cocina-last-call-done">
          <span>{undo}</span>
          <button
            type="button"
            className="cocina-undo-button"
            disabled={busy}
            onClick={() => {
              setUndo(null);
              void change({ state: 'open' });
            }}
          >
            {KC.undo}
          </button>
        </p>
      )}
      {error !== null && (
        <p className="notice notice-error cocina-close-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="pos-chip"
            onClick={() => {
              setError(null);
            }}
          >
            {KC.ok}
          </button>
        </p>
      )}
      {picking && (
        <Sheet
          title={KC.minutesTitle}
          onClose={() => {
            setPicking(false);
          }}
        >
          <div className="pos-quick cocina-close-minutes" data-testid="cocina-close-minutes">
            {LAST_CALL_MINUTES.map((minutes) => (
              <button
                key={minutes}
                type="button"
                className="pos-chip"
                aria-label={KC.minutesLabel(minutes)}
                disabled={busy}
                onClick={() => {
                  void lastCall(minutes);
                }}
              >
                {KC.minutes(minutes)}
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}

/** What a change that did not go says: no network, no permission, or the server's own words. */
function refusalText(state: KitchenState, failure: unknown): string {
  const refusal = kitchenRefusal(failure);
  if (refusal.kind === 'offline') return KC.offline[state];
  if (refusal.kind === 'forbidden') return KC.forbidden;
  if (refusal.kind === 'said') return refusal.message;
  return KC.failed[state];
}
