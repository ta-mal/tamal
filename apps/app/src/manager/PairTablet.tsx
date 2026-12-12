import { type SyntheticEvent, useEffect, useState } from 'react';
import { type ApiClient, isApiError, type LocationRef, type PairingCode } from '@tamal/api-client';
import { clock, S } from '../strings';
import { Spinner } from '../ui/Shell';
import { Qr } from './Qr';

interface Props {
  api: ApiClient;
  locations: LocationRef[];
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
export function PairTablet({ api, locations }: Props) {
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState(false);
  const [code, setCode] = useState<PairingCode | null>(null);
  const [problem, setProblem] = useState<{ text: string; warn: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const left = useLeft(code?.expires_at ?? null);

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
        setProblem({ text: error.messageEs, warn: true });
      } else if (isApiError(error) && error.status === 403) {
        setProblem({ text: S.manager.forbidden, warn: false });
      } else {
        setProblem({ text: isApiError(error) ? error.messageEs : S.pairing.offline, warn: false });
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
        <h1 id="qr-title" className="title">
          {S.manager.pairTitle}
        </h1>
        <p>{S.manager.scanThis(name.trim())}</p>
        <div className="qr-frame" data-expired={expired}>
          <Qr text={code.qr_text} label={S.manager.scanThis(name.trim())} />
        </div>
        <p className={expired ? 'notice' : 'countdown mono'} role="timer" aria-live="off">
          {expired ? S.manager.expired : S.manager.expiresIn(clock(left))}
        </p>
        <div className="row">
          <button
            type="button"
            className={expired ? 'btn btn-primary btn-pos' : 'btn btn-outline btn-pos'}
            disabled={busy}
            onClick={() => void create()}
          >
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
        <p className={problem.warn ? 'notice' : 'notice notice-error'} role="alert">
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
