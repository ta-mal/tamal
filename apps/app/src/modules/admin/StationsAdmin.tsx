import { useShowBranch } from '../../shell/branch';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { newIdempotencyKey, type Station, type StationKind } from '@tamal/api-client';
import { S } from '../../strings';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Shell';
import type { AdminContextValue } from './AdminContext';
import { checkName, dropRow, orderedStations, replaceRow } from './floor';
import {
  AskWrite,
  FormPanel,
  isGone,
  type Problem,
  sendEdit,
  useShownRow,
  useWrite,
} from './FormPanel';
import {
  LoadFailed,
  LocationPicker,
  type Note,
  Notes,
  RowActions,
  useFocusKept,
  useFocusReturn,
  useServerData,
} from './kit';

const T = S.admin.stations;
const KINDS: readonly StationKind[] = ['kitchen', 'bar', 'other'];

/** A new station, or one to change. What was not touched follows what the server last said. */
function StationPanel({
  admin,
  station: now,
  place,
  reload,
  onSaved,
  onGone,
  onClose,
}: {
  admin: AdminContextValue;
  /** The one to change; none for a new one. */
  station: Station | undefined;
  place: string;
  reload: () => void;
  onSaved: (saved: Station, text: string) => void;
  onGone: (text: string) => void;
  onClose: (unknown: boolean) => void;
}) {
  const { api, onExpired } = admin;
  const { busy, write } = useWrite(onExpired, reload);
  const [typed, setTyped] = useState<{ name?: string; kind?: StationKind }>({});
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const key = useRef(newIdempotencyKey());
  const id = useId();
  const station = useShownRow(
    now,
    (a, b) => a.name === b.name && a.kind === b.kind,
    Object.keys(typed).length > 0,
    problem,
  );
  const name = typed.name ?? station?.name ?? '';
  const kind = typed.kind ?? station?.kind ?? 'kitchen';
  const dirty = name.trim() !== (station?.name ?? '') || kind !== (station?.kind ?? 'kitchen');
  const put = (next: { name?: string; kind?: StationKind }) => {
    setTyped((now) => ({ ...now, ...next }));
    setError(null);
    setProblem(null);
    key.current = newIdempotencyKey(); // another request; a retry with nothing typed is the same
  };

  async function submit() {
    const checked = checkName(name);
    if (!checked.ok) {
      setError(T.nameError);
      return;
    }
    const body = { name: checked.value, kind };
    const again = problem?.lost === true;
    setProblem(null);
    const failed = await write(async () => {
      if (station === undefined) {
        const made = await api.call('createStation', {
          body: { location_id: place, ...body },
          idempotencyKey: key.current,
        });
        onSaved(made, T.added(made.name));
        return;
      }
      const path = { id: station.id };
      const saved = await sendEdit(
        again,
        () => api.call('updateStation', { path, body: { ...body, version: station.version } }),
        () => api.call('getStation', { path }),
        (row) => row.name === body.name && row.kind === kind,
      );
      onSaved(saved, T.saved(saved.name));
    });
    if (failed !== null && isGone(failed)) onGone(failed.text);
    else setProblem(failed);
  }

  return (
    <FormPanel
      title={station === undefined ? T.add : S.admin.common.edit(station.name)}
      button={station === undefined ? T.add : S.admin.common.save}
      dirty={dirty}
      busy={busy}
      problem={problem}
      canSave={station === undefined || dirty}
      onSubmit={() => void submit()}
      onClose={() => {
        onClose(problem?.lost === true);
      }}
    >
      <div className="field">
        <label htmlFor={`${id}-n`}>{T.name}</label>
        <input
          id={`${id}-n`}
          value={name}
          placeholder={T.namePlaceholder}
          autoComplete="off"
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-e`}
          onChange={(e) => {
            put({ name: e.target.value });
          }}
        />
        {error !== null && (
          <span id={`${id}-e`} className="field-error" role="alert">
            {error}
          </span>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-k`}>{T.kind}</label>
        <select
          id={`${id}-k`}
          value={kind}
          onChange={(e) => {
            put({ kind: e.target.value as StationKind });
          }}
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {T.kinds[k]}
            </option>
          ))}
        </select>
      </div>
    </FormPanel>
  );
}

/** The prep stations (contract 3): add, rename, change the kind and archive, per location. */
export function StationsAdmin({ admin }: { admin: AdminContextValue }) {
  const { api, locations, onExpired } = admin;
  const [place, setPlace] = useState(locations[0]?.id ?? '');
  useShowBranch(locations.find((l) => l.id === place)?.name);
  const [note, setNote] = useState<Note | null>(null);
  const [panel, setPanel] = useState<Station | 'new' | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const {
    data: stations,
    failed,
    reload,
    change,
  } = useServerData<Station[]>(() => api.listAll('listStations'), api, onExpired, T.loadError);
  const focusBack = useFocusReturn(asking, root);
  useFocusKept(panel === null ? null : panel === 'new' ? 'new' : `edit-${panel.id}`, root);
  const { busy: toggling, write } = useWrite(onExpired, reload);

  if (place === '') return <p className="notice">{S.admin.common.noPlace}</p>;

  const shown = orderedStations(
    (stations ?? []).filter((s) => s.location_id === place && s.is_active !== false),
  );
  const open = (what: Station | 'new') => () => {
    setNote(null);
    setAsking(null);
    setPanel(what);
  };
  const unknown = () => {
    setNote({ text: S.admin.common.leftUnknown, tone: 'error' });
    reload();
  };
  const gone = (text: string) => {
    setNote({ text, tone: 'error' });
    setPanel(null);
    setAsking(null);
  };

  // TM-2116: "Recibe en pantalla", one tap in the row; the server checks `catalog.write`.
  const screen = async (station: Station, on: boolean) => {
    setNote(null);
    const failed = await write(async () => {
      const saved = await api.call('updateStation', {
        path: { id: station.id },
        body: { receives_on_screen: on, version: station.version },
      });
      change((rows) => replaceRow(rows, saved));
      toast.success(
        saved.receives_on_screen ? T.onScreenOn(saved.name) : T.onScreenOff(saved.name),
      );
    });
    if (failed === null) return;
    if (isGone(failed)) gone(failed.text);
    else if (failed.lost) unknown();
    else setNote({ text: failed.text, tone: 'error' });
  };

  const archive = async (station: Station) => {
    await api.call('archiveStation', { path: { id: station.id } });
    change((rows) => dropRow(rows, station.id));
    toast.success(T.archived(station.name));
    focusBack(`archive-${station.id}`);
    setAsking(null);
  };

  return (
    <div className="stack admin-screen" ref={root} tabIndex={-1}>
      <div className="admin-bar">
        <LocationPicker
          locations={locations}
          value={place}
          disabled={archiving}
          onChange={(id) => {
            setPlace(id);
            setNote(null);
            setAsking(null);
          }}
        />
        {stations !== null && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={archiving}
            onClick={open('new')}
          >
            <Icon name="plus" />
            {T.add}
          </button>
        )}
      </div>
      <Notes note={note} />
      <LoadFailed failed={failed} onRetry={reload} />
      {stations === null ? (
        failed === null && (
          <p className="progress">
            <Spinner />
            {T.loading}
          </p>
        )
      ) : shown.length === 0 ? (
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
                    disabled={toggling || archiving}
                    aria-describedby={`screen-help-${s.id}`}
                    onChange={(e) => void screen(s, e.target.checked)}
                  />
                  {T.onScreen}
                </label>
                <p className="hint" id={`screen-help-${s.id}`}>
                  {T.onScreenHelp}
                </p>
              </div>
              {asking === s.id ? (
                <AskWrite
                  title={T.archiveTitle(s.name)}
                  body={T.archiveBody}
                  call={() => archive(s)}
                  onExpired={onExpired}
                  reload={reload}
                  onBusy={setArchiving}
                  onUnknown={unknown}
                  onGone={gone}
                  onCancel={() => {
                    focusBack(`archive-${s.id}`);
                    setAsking(null);
                  }}
                />
              ) : (
                <RowActions
                  idKey={s.id}
                  what={s.name}
                  disabled={archiving}
                  onEdit={open(s)}
                  onArchive={() => {
                    setNote(null);
                    setAsking(s.id);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {panel !== null && (
        <StationPanel
          admin={admin}
          station={
            panel === 'new' ? undefined : (stations?.find((s) => s.id === panel.id) ?? panel)
          }
          place={place}
          reload={reload}
          onSaved={(saved, text) => {
            change((rows) => replaceRow(rows, saved));
            toast.success(text);
            setPanel(null);
          }}
          onGone={gone}
          onClose={(lost) => {
            setPanel(null);
            if (lost) unknown();
          }}
        />
      )}
    </div>
  );
}
