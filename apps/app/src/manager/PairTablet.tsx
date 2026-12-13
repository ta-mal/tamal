import { type SyntheticEvent, useEffect, useRef, useState } from 'react';
import { type ApiClient, isApiError, type LocationRef, type PairingCode } from '@tamal/api-client';
import { clock, S } from '../strings';
import { Spinner } from '../ui/Shell';
import { Qr } from './Qr';

interface Props {
  api: ApiClient;
  locations: LocationRef[];
  /** The name of the tablet a live QR is for, or null when none is on screen. */
  onShowing?: (pendingName: string | null) => void;
  /** Names of the tablets already paired: a second "Caja 1" would make un-pairing a guess. */
  takenNames?: readonly string[];
}

const same = (a: string, b: string) =>
  a.trim().localeCompare(b.trim(), 'es-MX', { sensitivity: 'base' }) === 0;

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
export function PairTablet({ api, locations, onShowing, takenNames = [] }: Props) {
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [code, setCode] = useState<PairingCode | null>(null);
  const [problem, setProblem] = useState<{ text: string; settings: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const left = useLeft(code?.expires_at ?? null);
  const qrTitle = useRef<HTMLHeadingElement>(null);

  // The button that made the QR is gone: keyboard and screen reader users land on the QR.
  useEffect(() => {
    if (code !== null) qrTitle.current?.focus();
  }, [code]);

  // The form is hidden while a QR is up, so the typed name is the one the QR was made with.
  const pending = code !== null && left > 0 ? name.trim() : null;
  useEffect(() => {
    onShowing?.(pending);
  }, [pending, onShowing]);
  // Closing (or a new round) leaves no QR behind for the list to watch.
  useEffect(
    () => () => {
      onShowing?.(null);
    },
    [onShowing],
  );

  async function create() {
    if (name.trim() === '') {
      setNameError(S.manager.nameMissing);
      return;
    }
    // TODO: #159 the server allows two tablets with one name; the list only knows its own scope.
    const taken = takenNames.find((n) => same(n, name));
    if (taken !== undefined) {
      setNameError(S.manager.nameTaken(taken));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      setCode(
        await api.call('createPairingCode', {
          body: { location_id: locationId, device_name: name.trim() },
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
    return (
      <section className="card stack pair-qr" aria-labelledby="qr-title">
        <h1 id="qr-title" className="title" tabIndex={-1} ref={qrTitle}>
          {S.manager.pairTitle}
        </h1>
        {!expired && <p>{S.manager.scanThis(name.trim())}</p>}
        <div className="qr-frame" data-expired={expired}>
          <Qr text={code.qr_text} label={S.manager.scanThis(name.trim())} />
        </div>
        {expired ? (
          <p className="notice" role="status">
            {S.manager.expired}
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
            onClick={() => void create()}
          >
            {/* TODO: #624 a new QR should cancel this one (today both stay live). */}
            {busy && <Spinner />}
            {S.manager.newCode}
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
    // The way out is the restaurant settings, which have no screen in the app yet.
    // TODO: #621 link "Ir a ajustes" here once the settings screen exists.
    return (
      <section className="card stack narrow" aria-labelledby="settings-title">
        <h1 id="settings-title" className="title">
          {S.manager.settingsTitle}
        </h1>
        <p className="notice" role="alert">
          {problem.text}
        </p>
        <button
          type="button"
          className="btn btn-outline btn-pos"
          disabled={busy}
          onClick={() => void create()}
        >
          {busy && <Spinner />}
          {S.manager.retry}
        </button>
      </section>
    );
  }

  return (
    <form className="card stack narrow" aria-labelledby="pair-title" onSubmit={submit} noValidate>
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
      {problem !== null && (
        <p className="notice notice-error" role="alert">
          {problem.text}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-pos" disabled={busy}>
        {busy && <Spinner />}
        {S.manager.create}
      </button>
    </form>
  );
}
