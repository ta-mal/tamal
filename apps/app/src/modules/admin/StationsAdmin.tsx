import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { isApiError, type Station, type StationKind } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import type { AdminContextValue } from './AdminContext';
import { checkName, dropRow, orderedStations, replaceRow } from './floor';
import {
  ConfirmArchive,
  EscForm,
  LocationPicker,
  type Note,
  Notes,
  RowActions,
  useFocusReturn,
  useRunner,
} from './kit';

const T = S.admin.stations;
const KINDS: readonly StationKind[] = ['kitchen', 'bar', 'other'];

/** A station's name and kind, in a form that adds one or edits one. */
function StationForm({
  formLabel,
  initial,
  button,
  focus,
  onSubmit,
  onCancel,
  busy,
}: {
  formLabel: string;
  initial: { name: string; kind: StationKind };
  button: string;
  focus?: boolean;
  onSubmit: (name: string, kind: StationKind) => Promise<string | null>;
  onCancel?: () => void;
  busy: boolean;
}) {
  const [name, setName] = useState(initial.name);
  const [kind, setKind] = useState<StationKind>(initial.kind);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus === true) input.current?.focus();
  }, [focus]);
  async function submit() {
    const checked = checkName(name);
    if (!checked.ok) {
      setError(T.nameError);
      return;
    }
    setError(null);
    const problem = await onSubmit(checked.value, kind);
    if (problem !== null) setError(problem);
    else if (initial.name === '') setName('');
  }
  return (
    <EscForm
      label={formLabel}
      className="admin-form"
      onSubmit={() => void submit()}
      {...(onCancel === undefined ? {} : { onCancel })}
    >
      <div className="field admin-grow">
        <label htmlFor={`${id}-n`}>{T.name}</label>
        <input
          id={`${id}-n`}
          ref={input}
          value={name}
          placeholder={T.namePlaceholder}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-e`}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
        {error !== null && (
          <span id={`${id}-e`} className="field-error">
            {error}
          </span>
        )}
      </div>
      <div className="field admin-seats">
        <label htmlFor={`${id}-k`}>{T.kind}</label>
        <select
          id={`${id}-k`}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as StationKind);
          }}
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {T.kinds[k]}
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {button}
        </button>
        {onCancel !== undefined && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
            {S.admin.common.cancel}
          </button>
        )}
      </div>
    </EscForm>
  );
}

/** The prep stations (contract 3): add, rename, change the kind and archive, per location. */
export function StationsAdmin({ admin }: { admin: AdminContextValue }) {
  const { api, locations, onExpired } = admin;
  const [place, setPlace] = useState(locations[0]?.id ?? '');
  const [stations, setStations] = useState<Station[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [note, setNote] = useState<Note | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  const { busy, run } = useRunner(onExpired, reload);
  const focusBack = useFocusReturn(editing ?? asking, root);

  useEffect(() => {
    const live = { on: true };
    setFailed(null);
    void (async () => {
      try {
        const rows = await api.listAll('listStations');
        if (live.on) setStations(rows);
      } catch (error) {
        if (!live.on) return;
        if (isApiError(error) && error.status === 401) onExpired();
        else setFailed(isApiError(error) && !error.unreachable ? error.messageEs : T.loadError);
      }
    })();
    return () => {
      live.on = false;
    };
  }, [api, attempt, onExpired]);

  if (place === '') return <p className="notice">{S.admin.common.noPlace}</p>;

  const shown = orderedStations(
    (stations ?? []).filter((s) => s.location_id === place && s.is_active !== false),
  );
  const say = (text: string) => {
    setNote({ text, tone: 'ok' });
  };
  const close = () => {
    setEditing(null);
    setAsking(null);
  };
  const change = (f: (rows: Station[]) => Station[]) => {
    setStations((rows) => (rows === null ? rows : f(rows)));
  };

  const add = async (name: string, kind: StationKind) => {
    setNote(null);
    return run(async () => {
      const made = await api.call('createStation', { body: { location_id: place, name, kind } });
      change((rows) => replaceRow(rows, made));
      say(T.added(made.name));
    });
  };

  const edit = async (station: Station, name: string, kind: StationKind) => {
    if (name === station.name && kind === station.kind) {
      focusBack(`edit-${station.id}`);
      close();
      return null;
    }
    setNote(null);
    return run(async () => {
      const saved = await api.call('updateStation', {
        path: { id: station.id },
        body: { name, kind, version: station.version },
      });
      change((rows) => replaceRow(rows, saved));
      say(T.saved(saved.name));
      focusBack(`edit-${station.id}`);
      close();
    });
  };

  const archive = async (station: Station) => {
    setNote(null);
    const problem = await run(async () => {
      await api.call('archiveStation', { path: { id: station.id } });
      change((rows) => dropRow(rows, station.id));
      say(T.archived(station.name));
      focusBack(`archive-${station.id}`);
      close();
    });
    if (problem !== null) setNote({ text: problem, tone: 'error' });
  };

  return (
    <div className="stack admin-screen" ref={root} tabIndex={-1}>
      <p className="hint">{T.intro}</p>
      <LocationPicker
        locations={locations}
        value={place}
        onChange={(id) => {
          setPlace(id);
          setNote(null);
          close();
        }}
      />
      <Notes note={note} />
      {failed !== null && (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {S.admin.common.retry}
          </button>
        </div>
      )}
      {stations === null ? (
        failed === null && (
          <p className="progress">
            <Spinner />
            {T.loading}
          </p>
        )
      ) : (
        <>
          {shown.length === 0 ? (
            <p className="lead">{T.empty}</p>
          ) : (
            <ul className="tablet-list">
              {shown.map((s) => (
                <li key={s.id} className="tablet-row">
                  <div className="tablet-what">
                    <p className="tablet-name">{s.name}</p>
                    <p className="tablet-meta">{T.kinds[s.kind]}</p>
                  </div>
                  {editing !== s.id && asking !== s.id && (
                    <RowActions
                      idKey={s.id}
                      what={s.name}
                      disabled={busy}
                      onEdit={() => {
                        setNote(null);
                        setAsking(null);
                        setEditing(s.id);
                      }}
                      onArchive={() => {
                        setNote(null);
                        setEditing(null);
                        setAsking(s.id);
                      }}
                    />
                  )}
                  {editing === s.id && (
                    <StationForm
                      formLabel={S.admin.common.edit(s.name)}
                      initial={{ name: s.name, kind: s.kind }}
                      button={S.admin.common.save}
                      focus
                      busy={busy}
                      onSubmit={(name, kind) => edit(s, name, kind)}
                      onCancel={() => {
                        focusBack(`edit-${s.id}`);
                        close();
                      }}
                    />
                  )}
                  {asking === s.id && (
                    <ConfirmArchive
                      title={T.archiveTitle(s.name)}
                      body={T.archiveBody}
                      busy={busy}
                      onYes={() => void archive(s)}
                      onCancel={() => {
                        focusBack(`archive-${s.id}`);
                        close();
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          <StationForm
            formLabel={T.add}
            initial={{ name: '', kind: 'kitchen' }}
            button={T.add}
            busy={busy}
            onSubmit={add}
          />
        </>
      )}
    </div>
  );
}
