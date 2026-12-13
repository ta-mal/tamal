import { type SyntheticEvent, useEffect, useRef, useState } from 'react';
import { type ApiClient, isApiError, type LocationRef, type PairingCode } from '@tamal/api-client';
import { clock, S } from '../strings';
import { Spinner } from '../ui/Shell';
import { Qr } from './Qr';

interface Props {
  api: ApiClient;
  locations: LocationRef[];
  /** A live QR is on screen (true) or gone (false): the tablet list watches meanwhile. */
  onShowing?: (showing: boolean) => void;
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
export function PairTablet({ api, locations, onShowing }: Props) {
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState(false);
  const [code, setCode] = useState<PairingCode | null>(null);
  const [problem, setProblem] = useState<{ text: string; settings: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const left = useLeft(code?.expires_at ?? null);
  const qrTitle = useRef<HTMLHeadingElement>(null);

  // The button that made the QR is gone: keyboard and screen reader users land on the QR.
  useEffect(() => {
    if (code !== null) qrTitle.current?.focus();
  }, [code]);

  const live = code !== null && left > 0;
  useEffect(() => {
    onShowing?.(live);
  }, [live, onShowing]);

  async function create() {
    if (name.trim() === '') {
      setNameError(true);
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
          aria-invalid={nameError}
          aria-describedby="tablet-name-hint"
          onChange={(e) => {
            setName(e.target.value);
            setNameError(false);
          }}
        />
        <span id="tablet-name-hint" className={nameError ? 'field-error' : 'hint'}>
          {nameError ? S.manager.nameMissing : S.manager.nameHint}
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
