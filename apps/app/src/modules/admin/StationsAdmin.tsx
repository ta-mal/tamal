import { useShowBranch } from '../../shell/branch';
import { useEffect, useId, useRef, useState } from 'react';
import { newIdempotencyKey, type Station, type StationKind } from '@tamal/api-client';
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
  useServerData,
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
  /** `key` is for a create: the same until a field changes, so a retry is the same request. */
  onSubmit: (name: string, kind: StationKind, key: string) => Promise<string | null>;
  onCancel?: () => void;
  busy: boolean;
}) {
  const [name, setName] = useState(initial.name);
  const [kind, setKind] = useState<StationKind>(initial.kind);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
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
    const problem = await onSubmit(checked.value, kind, key.current);
    if (problem !== null) setError(problem);
    else if (initial.name === '') {
      setName('');
      key.current = newIdempotencyKey();
    }
  }
  return (
    <EscForm
      label={formLabel}
      className="admin-form"
      busy={busy}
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
            key.current = newIdempotencyKey();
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
            key.current = newIdempotencyKey();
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
  useShowBranch(locations.find((l) => l.id === place)?.name);
  const [note, setNote] = useState<Note | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const {
    data: stations,
    failed,
    reload,
    change,
  } = useServerData<Station[]>(() => api.listAll('listStations'), api, onExpired, T.loadError);
  const { busy, run } = useRunner(onExpired, reload);
  const focusBack = useFocusReturn(editing ?? asking, root);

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

  const add = async (name: string, kind: StationKind, key: string) => {
    setNote(null);
    return run(async () => {
      const made = await api.call('createStation', {
        body: { location_id: place, name, kind },
        idempotencyKey: key,
      });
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

  // TM-2116: "Recibe en pantalla", one tap in the row; the server checks `catalog.write`.
  const screen = async (station: Station, on: boolean) => {
    setNote(null);
    const problem = await run(async () => {
      const saved = await api.call('updateStation', {
        path: { id: station.id },
        body: { receives_on_screen: on, version: station.version },
      });
      change((rows) => replaceRow(rows, saved));
      say(saved.receives_on_screen ? T.onScreenOn(saved.name) : T.onScreenOff(saved.name));
    });
    if (problem !== null) setNote({ text: problem, tone: 'error' });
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
        disabled={busy}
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
          <button type="button" className="btn btn-outline" disabled={busy} onClick={reload}>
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
                    <p className="tablet-meta">
                      {s.receives_on_screen === true
                        ? `${T.kinds[s.kind]} · ${T.onScreen}`
                        : T.kinds[s.kind]}
                    </p>
                    <label className="admin-check">
                      <input
                        type="checkbox"
                        checked={s.receives_on_screen === true}
                        disabled={busy}
                        aria-describedby={`screen-help-${s.id}`}
                        onChange={(e) => void screen(s, e.target.checked)}
                      />
                      {T.onScreen}
                    </label>
                    <p className="hint" id={`screen-help-${s.id}`}>
                      {T.onScreenHelp}
                    </p>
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
            key={place}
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
