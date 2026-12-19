import { type SyntheticEvent, useEffect, useRef, useState } from 'react';
import {
  type ApiClient,
  type Device,
  isApiError,
  type LocationRef,
  type PairingCode,
} from '@tamal/api-client';
import { clock, S } from '../strings';
import { Spinner } from '../ui/Shell';
import { Qr } from './Qr';
import { nameTaken, type PendingQr } from './tablets';

interface Props {
  api: ApiClient;
  locations: LocationRef[];
  /** The tablet a live QR is for, or null when none is on screen. */
  onShowing?: (pending: PendingQr | null) => void;
  /** The tablets already paired: a second "Caja 1" in one place would make un-pairing a guess. */
  tablets?: readonly Device[];
  /** Goes up when the tablet the QR was for has paired: the spent QR closes. */
  spent?: number;
  /** Opens the restaurant settings; given only to a caller who may save them. */
  onSettings?: () => void;
}

/** Seconds left until `iso`, ticking. */
function useLeft(iso: string | null): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (iso === null) return;
    const t = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(t);
    };
  }, [iso]);
  return iso === null ? 0 : Math.max(0, Date.parse(iso) - now);
}

/**
 * The manager makes a one-time QR for one tablet (contract 5.8): the location, the tablet's name,
 * then the QR with its 5-minute countdown. Settings must be saved first (`422 settings_not_saved`).
 */
export function PairTablet({
  api,
  locations,
  onShowing,
  tablets = [],
  spent = 0,
  onSettings,
}: Props) {
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [name, setName] = useState('');
  /** A register with no camera: the phone shows a code to type, not a QR (#319). */
  const [typed, setTyped] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [code, setCode] = useState<PairingCode | null>(null);
  const [problem, setProblem] = useState<{ text: string; settings: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const left = useLeft(code?.expires_at ?? null);
  const qrTitle = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  // The button that made the QR is gone: keyboard and screen reader users land on the QR.
  useEffect(() => {
    if (code !== null) qrTitle.current?.focus();
  }, [code]);

  // The QR on screen, by its id: the tablet it pairs carries it (#653).
  const pendingCodeId = code !== null && left > 0 ? code.id : null;
  useEffect(() => {
    onShowing?.(pendingCodeId === null ? null : { codeId: pendingCodeId });
  }, [pendingCodeId, onShowing]);
  // Leaving the screen leaves no QR behind for the list to watch.
  useEffect(
    () => () => {
      onShowing?.(null);
    },
    [onShowing],
  );

  // Its tablet paired: the QR is spent. Back to the form, keeping the chosen location.
  const lastSpent = useRef(spent);
  useEffect(() => {
    if (spent === lastSpent.current) return;
    lastSpent.current = spent;
    setCode(null);
    setName('');
  }, [spent]);
  // Focus follows the form back once its input is on screen.
  useEffect(() => {
    if (code === null && spent > 0) nameInput.current?.focus();
  }, [code, spent]);

  async function create(way: 'qr' | 'typed' = typed ? 'typed' : 'qr') {
    if (name.trim() === '') {
      setNameError(S.manager.nameMissing);
      return;
    }
    // TODO: #159 the server allows two tablets with one name in a place; this is the app's rule.
    const taken = nameTaken(tablets, name, locationId);
    if (taken !== undefined) {
      setNameError(S.manager.nameTaken(taken.name));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      setCode(
        await api.call('createPairingCode', {
          body: { location_id: locationId, device_name: name.trim(), way },
        }),
      );
    } catch (error) {
      if (isApiError(error) && error.code === 'settings_not_saved') {
        setProblem({ text: error.messageEs, settings: true });
      } else if (isApiError(error) && error.status === 403) {
        setProblem({ text: S.manager.forbidden, settings: false });
      } else {
        setProblem({
          text: isApiError(error) && !error.unreachable ? error.messageEs : S.pairing.offline,
          settings: false,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  function submit(e: SyntheticEvent) {
    e.preventDefault();
    void create();
  }

  if (code !== null) {
    const expired = left === 0;
    const isTyped = code.way === 'typed';
    return (
      <section className="card card-glass stack pair-qr" aria-labelledby="qr-title">
        <h1 id="qr-title" className="title" tabIndex={-1} ref={qrTitle}>
          {S.manager.pairTitle}
        </h1>
        {!expired && (
          <p>{isTyped ? S.manager.typeThis(name.trim()) : S.manager.scanThis(name.trim())}</p>
        )}
        {isTyped || code.qr_text === null || code.qr_text === undefined ? (
          <p className="typed-code mono" data-expired={expired} data-testid="typed-code">
            {code.code}
          </p>
        ) : (
          <div className="qr-frame" data-expired={expired}>
            <Qr text={code.qr_text} label={S.manager.scanThis(name.trim())} />
          </div>
        )}
        {expired ? (
          <p className="notice" role="status">
            {isTyped ? S.manager.typedExpired : S.manager.expired}
          </p>
        ) : (
          <p className="countdown" role="timer" aria-live="off">
            {S.manager.expiresIn} <strong className="mono">{clock(left)}</strong>
          </p>
        )}
        <div className="row">
          <button
            type="button"
            className={expired ? 'btn btn-primary btn-pos' : 'btn btn-outline btn-pos'}
            disabled={busy}
            onClick={() => void create(code.way === 'typed' ? 'typed' : 'qr')}
          >
            {busy && <Spinner />}
            {isTyped ? S.manager.newTyped : S.manager.newCode}
          </button>
          <button
            type="button"
            className={expired ? 'btn btn-outline btn-pos' : 'btn btn-primary btn-pos'}
            onClick={() => {
              setCode(null);
              setName('');
            }}
          >
            {S.manager.done}
          </button>
        </div>
      </section>
    );
  }

  if (problem?.settings === true) {
    // The way out is the restaurant settings, for whoever may save them; the others are told who can.
    return (
      <section className="card card-glass stack narrow" aria-labelledby="settings-title">
        <h1 id="settings-title" className="title">
          {S.manager.settingsTitle}
        </h1>
        <p className="notice" role="alert">
          {problem.text}
        </p>
        <div className="row">
          {onSettings !== undefined && (
            <button type="button" className="btn btn-primary btn-pos" onClick={onSettings}>
              {S.manager.toSettings}
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline btn-pos"
            disabled={busy}
            onClick={() => void create()}
          >
            {busy && <Spinner />}
            {S.manager.retry}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form
      className="card card-glass stack narrow"
      aria-labelledby="pair-title"
      onSubmit={submit}
      noValidate
    >
      <h1 id="pair-title" className="title">
        {S.manager.pairTitle}
      </h1>
      {locations.length > 1 && (
        <div className="field">
          <label htmlFor="location">{S.manager.location}</label>
          <select
            id="location"
            value={locationId}
            onChange={(e) => {
              setLocationId(e.target.value);
            }}
          >
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor="tablet-name">{S.manager.name}</label>
        <input
          id="tablet-name"
          ref={nameInput}
          maxLength={120}
          placeholder={S.manager.namePlaceholder}
          value={name}
          aria-invalid={nameError !== null}
          aria-describedby="tablet-name-hint"
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
          }}
        />
        <span id="tablet-name-hint" className={nameError !== null ? 'field-error' : 'hint'}>
          {nameError ?? S.manager.nameHint}
        </span>
      </div>
      <div className="field">
        <label className="check" htmlFor="no-camera">
          <input
            id="no-camera"
            type="checkbox"
            checked={typed}
            aria-describedby="no-camera-hint"
            onChange={(e) => {
              setTyped(e.target.checked);
            }}
          />
          {S.manager.noCamera}
        </label>
        <span id="no-camera-hint" className="hint">
          {S.manager.noCameraHint}
        </span>
      </div>
      {problem !== null && (
        <p className="notice notice-error" role="alert">
          {problem.text}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-pos" disabled={busy}>
        {busy && <Spinner />}
        {typed ? S.manager.createTyped : S.manager.create}
      </button>
    </form>
  );
}
