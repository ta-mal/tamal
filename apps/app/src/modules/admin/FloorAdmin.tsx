import { useShowBranch } from '../../shell/branch';
import { useEffect, useId, useRef, useState } from 'react';
import { type Area, newIdempotencyKey, type Table } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import type { AdminContextValue } from './AdminContext';
import {
  checkLabel,
  checkName,
  dropRow,
  labelTaken,
  moveInOrder,
  nextSortOrder,
  orderedAreas,
  orderedTables,
  parseSeats,
  replaceRow,
} from './floor';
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
import {
  focusIsLost,
  PrintCodes,
  QrButtonSlot,
  qrShown,
  QrStatus,
  TableQrPanel,
  useTableQr,
} from './TableQrPanel';

const F = S.admin.floor;

interface Data {
  areas: Area[];
  tables: Table[];
}

/** An area's name, in a form that adds one or renames one. */
function AreaForm({
  formLabel,
  initial,
  button,
  focus,
  onSubmit,
  onCancel,
  busy,
}: {
  formLabel: string;
  initial: string;
  button: string;
  focus?: boolean;
  /** `key` is for a create: the same until the text changes, so a retry is the same request. */
  onSubmit: (name: string, key: string) => Promise<string | null>;
  onCancel?: () => void;
  busy: boolean;
}) {
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus === true) input.current?.focus();
  }, [focus]);
  async function submit() {
    const checked = checkName(text);
    if (!checked.ok) {
      setError(F.areaError);
      return;
    }
    setError(null);
    const problem = await onSubmit(checked.value, key.current);
    if (problem !== null) setError(problem);
    else if (initial === '') {
      setText('');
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
        <label htmlFor={`${id}-n`}>{F.areaName}</label>
        <input
          id={`${id}-n`}
          ref={input}
          value={text}
          placeholder={F.areaPlaceholder}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-e`}
          onChange={(e) => {
            setText(e.target.value);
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

/** A table's label and seats, in a form that adds one or edits one. */
function TableForm({
  formLabel,
  initial,
  button,
  focus,
  taken,
  onSubmit,
  onCancel,
  busy,
}: {
  formLabel: string;
  initial: { label: string; seats: string };
  button: string;
  focus?: boolean;
  /** Is this label already a table of the place? */
  taken: (label: string) => boolean;
  /** `key` is for a create: the same until a field changes, so a retry is the same request. */
  onSubmit: (label: string, seats: number | null, key: string) => Promise<string | null>;
  onCancel?: () => void;
  busy: boolean;
}) {
  const [label, setLabel] = useState(initial.label);
  const [seats, setSeats] = useState(initial.seats);
  const [error, setError] = useState<{ field: 'label' | 'seats'; text: string } | null>(null);
  const key = useRef(newIdempotencyKey());
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus === true) input.current?.focus();
  }, [focus]);
  async function submit() {
    const checked = checkLabel(label);
    const count = parseSeats(seats);
    if (!checked.ok) {
      setError({ field: 'label', text: F.labelError });
      return;
    }
    if (taken(checked.value)) {
      setError({ field: 'label', text: F.labelTaken(checked.value) });
      return;
    }
    if (!count.ok) {
      setError({ field: 'seats', text: F.seatsError });
      return;
    }
    setError(null);
    const problem = await onSubmit(checked.value, count.value, key.current);
    if (problem !== null) setError({ field: 'label', text: problem });
    else if (initial.label === '') {
      setLabel('');
      setSeats('');
      key.current = newIdempotencyKey();
    }
  }
  const bad = (field: 'label' | 'seats') => error?.field === field;
  return (
    <EscForm
      label={formLabel}
      className="admin-form"
      busy={busy}
      onSubmit={() => void submit()}
      {...(onCancel === undefined ? {} : { onCancel })}
    >
      <div className="field admin-grow">
        <label htmlFor={`${id}-l`}>{F.tableLabel}</label>
        <input
          id={`${id}-l`}
          ref={input}
          value={label}
          aria-invalid={bad('label')}
          aria-describedby={bad('label') ? `${id}-e` : undefined}
          onChange={(e) => {
            setLabel(e.target.value);
            setError(null);
            key.current = newIdempotencyKey();
          }}
        />
      </div>
      <div className="field admin-seats">
        <label htmlFor={`${id}-s`}>{F.tableSeats}</label>
        <input
          id={`${id}-s`}
          inputMode="numeric"
          value={seats}
          aria-invalid={bad('seats')}
          aria-describedby={bad('seats') ? `${id}-e` : undefined}
          onChange={(e) => {
            setSeats(e.target.value);
            setError(null);
            key.current = newIdempotencyKey();
          }}
        />
      </div>
      {error !== null && (
        <span id={`${id}-e`} className="field-error admin-error">
          {error.text}
        </span>
      )}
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

/**
 * Areas and tables (contract 3, "Floor and stations"): add, rename, reorder and archive, for
 * one location at a time. Every answer of the server replaces its row on screen, so the list
 * is what the server last said; a row that changed or vanished meanwhile reloads the lists.
 */
export function FloorAdmin({ admin }: { admin: AdminContextValue }) {
  const { api, locations, onExpired } = admin;
  const [place, setPlace] = useState(locations[0]?.id ?? '');
  useShowBranch(locations.find((l) => l.id === place)?.name);
  const [note, setNote] = useState<Note | null>(null);
  /** What is open: a rename or edit form (`a:<id>`, `t:<id>`), and a question (same keys). */
  const [editing, setEditing] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const {
    data,
    failed,
    reload,
    change: changeData,
  } = useServerData<Data>(
    async () => {
      const [areas, tables] = await Promise.all([
        api.listAll('listAreas'),
        api.listAll('listTables'),
      ]);
      return { areas, tables };
    },
    api,
    onExpired,
    F.loadError,
  );
  const { busy, run } = useRunner(onExpired, reload);
  const focusBack = useFocusReturn(editing ?? asking, root);
  /** The table whose QR is open (its id). */
  const [qrOpen, setQrOpen] = useState<string | null>(null);
  const qr = useTableQr({ api, place, onExpired, report: setNote });
  // The table whose "Código QR" button gets the keyboard back after its panel closes. While the
  // status is asked again the button is off (it cannot hold focus), so this waits for it.
  const [qrBack, setQrBack] = useState<string | null>(null);
  useEffect(() => {
    if (qrBack === null || qr.stale) return;
    const button = document.getElementById(`qr-button-${qrBack}`);
    if (focusIsLost(button)) button?.focus();
    setQrBack(null);
  }, [qrBack, qr.stale]);
  /** A create's number stays with its key, so a retry sends the same body (else: 409). */
  const pinned = useRef(new Map<string, number>());
  const numberFor = (key: string, next: () => number) => {
    let n = pinned.current.get(key);
    if (n === undefined) {
      n = next();
      pinned.current.set(key, n);
    }
    return n;
  };

  if (place === '') return <p className="notice">{S.admin.common.noPlace}</p>;

  const areas = orderedAreas(
    (data?.areas ?? []).filter((a) => a.location_id === place && a.is_active !== false),
  );
  const areaIds = new Set(areas.map((a) => a.id));
  const tables = (data?.tables ?? []).filter(
    (t) => areaIds.has(t.area_id) && t.is_active !== false,
  );
  const tablesOf = (areaId: string) => orderedTables(tables.filter((t) => t.area_id === areaId));

  const change = changeData;
  const say = (text: string) => {
    setNote({ text, tone: 'ok' });
  };
  /** A write from a row's button: its problem goes in the note at the top. */
  async function act(call: () => Promise<void>, options?: { reload?: boolean }) {
    setNote(null);
    const problem = await run(call, options);
    if (problem !== null) setNote({ text: problem, tone: 'error' });
  }
  /** A write from a form: its problem goes back to the form. */
  async function submit(call: () => Promise<void>): Promise<string | null> {
    setNote(null);
    return run(call);
  }
  const close = () => {
    setEditing(null);
    setAsking(null);
  };

  const addArea = (name: string, key: string) =>
    submit(async () => {
      const made = await api.call('createArea', {
        body: {
          location_id: place,
          name,
          sort_order: numberFor(key, () => nextSortOrder(areas)),
        },
        idempotencyKey: key,
      });
      change((d) => ({ ...d, areas: replaceRow(d.areas, made) }));
      say(F.areaAdded(made.name));
    });

  const renameArea = (area: Area, name: string) => {
    if (name === area.name) {
      focusBack(`edit-${area.id}`);
      close();
      return Promise.resolve(null);
    }
    return submit(async () => {
      const saved = await api.call('updateArea', {
        path: { id: area.id },
        body: { name, version: area.version },
      });
      change((d) => ({ ...d, areas: replaceRow(d.areas, saved) }));
      say(F.areaSaved(saved.name));
      focusBack(`edit-${area.id}`);
      close();
    });
  };

  const moveArea = (area: Area, by: -1 | 1) =>
    act(
      async () => {
        for (const m of moveInOrder(areas, area.id, by)) {
          const row = areas.find((a) => a.id === m.id);
          if (row === undefined) continue;
          const saved = await api.call('updateArea', {
            path: { id: row.id },
            body: { sort_order: m.sort_order, version: row.version },
          });
          change((d) => ({ ...d, areas: replaceRow(d.areas, saved) }));
        }
        say(F.areaMoved(area.name));
      },
      { reload: true },
    );

  const archiveArea = (area: Area) =>
    act(async () => {
      await api.call('archiveArea', { path: { id: area.id } });
      change((d) => ({ areas: dropRow(d.areas, area.id), tables: d.tables }));
      say(F.areaArchived(area.name));
      focusBack(`archive-${area.id}`);
      close();
    });

  const addTable = (area: Area, label: string, seats: number | null, key: string) =>
    submit(async () => {
      const made = await api.call('createTable', {
        body: {
          area_id: area.id,
          label,
          sort_order: numberFor(key, () => nextSortOrder(tablesOf(area.id))),
          ...(seats === null ? {} : { seats }),
        },
        idempotencyKey: key,
      });
      change((d) => ({ ...d, tables: replaceRow(d.tables, made) }));
      say(F.tableAdded(made.label));
    });

  const editTable = (table: Table, label: string, seats: number | null) => {
    if (label === table.label && seats === (table.seats ?? null)) {
      focusBack(`edit-${table.id}`);
      close();
      return Promise.resolve(null);
    }
    return submit(async () => {
      const saved = await api.call('updateTable', {
        path: { id: table.id },
        body: { label, seats, version: table.version },
      });
      change((d) => ({ ...d, tables: replaceRow(d.tables, saved) }));
      say(F.tableSaved(saved.label));
      focusBack(`edit-${table.id}`);
      close();
    });
  };

  const moveTable = (table: Table, by: -1 | 1) =>
    act(
      async () => {
        const siblings = tablesOf(table.area_id);
        for (const m of moveInOrder(siblings, table.id, by)) {
          const row = siblings.find((t) => t.id === m.id);
          if (row === undefined) continue;
          const saved = await api.call('updateTable', {
            path: { id: row.id },
            body: { sort_order: m.sort_order, version: row.version },
          });
          change((d) => ({ ...d, tables: replaceRow(d.tables, saved) }));
        }
        say(F.tableMoved(table.label));
      },
      { reload: true },
    );

  const archiveTable = (table: Table) =>
    act(async () => {
      await api.call('archiveTable', { path: { id: table.id } });
      change((d) => ({ areas: d.areas, tables: dropRow(d.tables, table.id) }));
      say(F.tableArchived(table.label));
      focusBack(`archive-${table.id}`);
      close();
    });

  return (
    <div className="stack admin-screen" ref={root} tabIndex={-1}>
      <p className="hint">{F.intro}</p>
      <LocationPicker
        locations={locations}
        value={place}
        disabled={busy || qr.busy}
        onChange={(id) => {
          setPlace(id);
          setNote(null);
          setQrOpen(null);
          close();
        }}
      />
      <Notes note={note} />
      <QrStatus qr={qr} />
      {data !== null && (
        <div className="row">
          <PrintCodes qr={qr} areas={areas} tables={tables} disabled={busy} />
        </div>
      )}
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
      {/* The list does not wait for the QR status. The status line, the print button and each
          table's QR button have their place from the first render (invisible until the status
          answers), and a reload of the status keeps its last answer: nothing moves under a tap. */}
      {data === null ? (
        failed === null && (
          <p className="progress">
            <Spinner />
            {F.loading}
          </p>
        )
      ) : (
        <>
          {areas.length === 0 && <p className="lead">{F.noAreas}</p>}
          {areas.map((area, index) => {
            const mine = tablesOf(area.id);
            const key = `a:${area.id}`;
            const headingId = `area-${area.id}`;
            return (
              <section key={area.id} className="admin-area" aria-labelledby={headingId}>
                <div className="admin-area-head">
                  <h3 id={headingId} className="admin-area-name">
                    {area.name}
                  </h3>
                  {editing !== key && asking !== key && (
                    <RowActions
                      idKey={area.id}
                      what={area.name}
                      canUp={index > 0}
                      canDown={index < areas.length - 1}
                      disabled={busy}
                      onUp={() => void moveArea(area, -1)}
                      onDown={() => void moveArea(area, 1)}
                      onEdit={() => {
                        setNote(null);
                        setAsking(null);
                        setEditing(key);
                      }}
                      onArchive={() => {
                        setNote(null);
                        setEditing(null);
                        setAsking(key);
                      }}
                    />
                  )}
                </div>
                {editing === key && (
                  <AreaForm
                    formLabel={S.admin.common.edit(area.name)}
                    initial={area.name}
                    button={S.admin.common.save}
                    focus
                    busy={busy}
                    onSubmit={(name) => renameArea(area, name)}
                    onCancel={() => {
                      focusBack(`edit-${area.id}`);
                      close();
                    }}
                  />
                )}
                {asking === key && (
                  <ConfirmArchive
                    title={F.archiveAreaTitle(area.name)}
                    body={F.archiveAreaBody}
                    busy={busy}
                    onYes={() => void archiveArea(area)}
                    onCancel={() => {
                      focusBack(`archive-${area.id}`);
                      close();
                    }}
                  />
                )}
                {mine.length === 0 ? (
                  <p className="hint">{F.noTables}</p>
                ) : (
                  <ul className="tablet-list">
                    {mine.map((table, at) => {
                      const tkey = `t:${table.id}`;
                      const what = F.tableWhat(table.label);
                      return (
                        <li key={table.id} className="tablet-row">
                          <div className="tablet-what">
                            <p className="tablet-name">{F.tableName(table.label)}</p>
                            {typeof table.seats === 'number' && (
                              <p className="tablet-meta">{F.seats(table.seats)}</p>
                            )}
                          </div>
                          {!qrShown(qr) && editing !== tkey && asking !== tkey && <QrButtonSlot />}
                          {qrShown(qr) && editing !== tkey && asking !== tkey && (
                            <button
                              type="button"
                              id={`qr-button-${table.id}`}
                              className="btn btn-outline"
                              aria-label={F.qr.buttonFor(what)}
                              disabled={qr.stale && qrOpen !== table.id}
                              aria-expanded={qrOpen === table.id}
                              aria-controls={`qr-${table.id}`}
                              onClick={() => {
                                setQrOpen(qrOpen === table.id ? null : table.id);
                                if (qrOpen === table.id) setQrBack(table.id);
                              }}
                            >
                              {F.qr.button}
                            </button>
                          )}
                          {editing !== tkey && asking !== tkey && (
                            <RowActions
                              idKey={table.id}
                              what={what}
                              canUp={at > 0}
                              canDown={at < mine.length - 1}
                              disabled={busy}
                              onUp={() => void moveTable(table, -1)}
                              onDown={() => void moveTable(table, 1)}
                              onEdit={() => {
                                setNote(null);
                                setAsking(null);
                                setEditing(tkey);
                              }}
                              onArchive={() => {
                                setNote(null);
                                setEditing(null);
                                setAsking(tkey);
                              }}
                            />
                          )}
                          {qrShown(qr) && qrOpen === table.id && (
                            <TableQrPanel
                              table={table}
                              qr={qr}
                              disabled={busy}
                              onClose={() => {
                                setQrOpen(null);
                                setQrBack(table.id);
                              }}
                            />
                          )}
                          {editing === tkey && (
                            <TableForm
                              formLabel={S.admin.common.edit(what)}
                              initial={{ label: table.label, seats: String(table.seats ?? '') }}
                              button={S.admin.common.save}
                              focus
                              busy={busy}
                              taken={(label) => labelTaken(tables, label, table.id)}
                              onSubmit={(label, seats) => editTable(table, label, seats)}
                              onCancel={() => {
                                focusBack(`edit-${table.id}`);
                                close();
                              }}
                            />
                          )}
                          {asking === tkey && (
                            <ConfirmArchive
                              title={F.archiveTableTitle(table.label)}
                              body={F.archiveTableBody}
                              busy={busy}
                              onYes={() => void archiveTable(table)}
                              onCancel={() => {
                                focusBack(`archive-${table.id}`);
                                close();
                              }}
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                <TableForm
                  formLabel={`${F.addTable}: ${area.name}`}
                  initial={{ label: '', seats: '' }}
                  button={F.addTable}
                  busy={busy}
                  taken={(label) => labelTaken(tables, label)}
                  onSubmit={(label, seats, key) => addTable(area, label, seats, key)}
                />
              </section>
            );
          })}
          <AreaForm
            key={place}
            formLabel={F.addAreaTitle}
            initial=""
            button={F.addArea}
            busy={busy}
            onSubmit={addArea}
          />
        </>
      )}
    </div>
  );
}
