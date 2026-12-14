import { useEffect, useId, useState } from 'react';
import { type ApiClient, isApiError, type Location, type MenuItem } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { availabilityBody } from './menuForm';

interface Props {
  api: ApiClient;
  item: MenuItem;
  locations: readonly Location[];
  /** The dish as the server now has it: the form keeps working from this version. */
  onSaved: (saved: MenuItem, notice: string) => void;
  /** Someone changed the dish meanwhile: the form reads it again and works from the new one. */
  onStale: () => Promise<void>;
}

/**
 * "Agotado" (#158): one tap takes a dish off sale at a location and one tap puts it back. With
 * more than one location the person picks which; the dish is read as that location sees it.
 */
export function SoldOut({ api, item, locations, onSaved, onStale }: Props) {
  const id = useId();
  const [locationId, setLocationId] = useState<string | null>(locations[0]?.id ?? null);
  const [seen, setSeen] = useState(item);
  // With several locations the dish is read again for the one picked; until then, no toggle.
  const [ready, setReady] = useState(locations.length < 2);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Another location may sell the dish differently: read it as that location sees it.
  useEffect(() => {
    if (locations.length < 2 || locationId === null) return;
    setReady(false);
    const run = { stopped: false };
    void (async () => {
      try {
        const there = await api.call('getMenuItem', {
          path: { id: item.id },
          query: { location_id: locationId },
        });
        if (!run.stopped) {
          setSeen(there);
          setReady(true);
        }
      } catch {
        if (!run.stopped) setProblem(S.menu.saveError);
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, item.id, locationId, locations.length]);

  const available = seen.is_available !== false;

  async function toggle() {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await api.call('updateMenuItem', {
        path: { id: item.id },
        body: availabilityBody({ ...seen, version: item.version }, !available, locationId),
      });
      setSeen(saved);
      onSaved(
        saved,
        available ? S.menu.soldOutDone(saved.name) : S.menu.backOnSaleDone(saved.name),
      );
    } catch (error) {
      setProblem(isApiError(error) && !error.unreachable ? error.messageEs : S.menu.saveError);
      if (isApiError(error) && error.code === 'version_conflict') {
        try {
          const fresh = await api.call('getMenuItem', {
            path: { id: item.id },
            ...(locationId === null ? {} : { query: { location_id: locationId } }),
          });
          setSeen(fresh);
          await onStale();
          setProblem(S.menu.soldOutChanged);
        } catch {
          // The first message stands.
        }
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="menu-soldout" aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} className="pane-subtitle">
        {S.menu.soldOutTitle}
      </h4>
      {locations.length > 1 && (
        <div className="field">
          <label htmlFor={`${id}-loc`}>{S.menu.soldOutLocation}</label>
          <select
            id={`${id}-loc`}
            value={locationId ?? ''}
            disabled={busy}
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
      <div className="row">
        <span className={available ? 'chip chip-ok' : 'chip chip-warn'} role="status">
          {available ? S.menu.onSale : S.menu.soldOutNow}
        </span>
        <button
          type="button"
          className="btn btn-outline btn-pos"
          disabled={busy || !ready}
          onClick={() => {
            void toggle();
          }}
        >
          {busy && <Spinner />}
          {available ? S.menu.markSoldOut : S.menu.backOnSale}
        </button>
      </div>
      {problem !== null && (
        <p className="notice notice-error" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
