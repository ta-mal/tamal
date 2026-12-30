import { useShowBranch } from '../../shell/branch';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type Area, newIdempotencyKey, type Table } from '@tamal/api-client';
import { S } from '../../strings';
import { Icon } from '../../ui/Icon';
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
import { PrintCodes, QrStatus, TableQrPanel, type TableQrState, useTableQr } from './TableQrPanel';

const F = S.admin.floor;

interface Data {
  areas: Area[];
  tables: Table[];
}

/** A new area, or one to rename. What was not touched follows what the server last said. */
function AreaPanel({
  admin,
  area: now,
  place,
  nextOrder,
  reload,
  onSaved,
  onGone,
  onClose,
}: {
  admin: AdminContextValue;
  /** The one to rename; none for a new one. */
  area: Area | undefined;
  place: string;
  nextOrder: number;
  reload: () => void;
  onSaved: (saved: Area, text: string) => void;
  onGone: (text: string) => void;
  onClose: (unknown: boolean) => void;
}) {
  const { api, onExpired } = admin;
  const { busy, write } = useWrite(onExpired, reload);
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The key with the number it was sent with: a retry is the very same request, or it is refused.
  const request = useRef({ key: newIdempotencyKey(), order: nextOrder });
  const id = useId();
  const area = useShownRow(now, (a, b) => a.name === b.name, typed !== null, problem);
  const name = typed ?? area?.name ?? '';
  const dirty = name.trim() !== (area?.name ?? '');

  async function submit() {
    const checked = checkName(name);
    if (!checked.ok) {
      setError(F.areaError);
      return;
    }
    const again = problem?.lost === true;
    setProblem(null);
    const failed = await write(async () => {
      if (area === undefined) {
        const made = await api.call('createArea', {
          body: { location_id: place, name: checked.value, sort_order: request.current.order },
          idempotencyKey: request.current.key,
        });
        onSaved(made, F.areaAdded(made.name));
        return;
      }
      const path = { id: area.id };
      const saved = await sendEdit(
        again,
        () =>
          api.call('updateArea', { path, body: { name: checked.value, version: area.version } }),
        () => api.call('getArea', { path }),
        (row) => row.name === checked.value,
      );
      onSaved(saved, F.areaSaved(saved.name));
    });
    if (failed !== null && isGone(failed)) onGone(failed.text);
    else setProblem(failed);
  }

  return (
    <FormPanel
      title={area === undefined ? F.addArea : S.admin.common.edit(area.name)}
      button={area === undefined ? F.addArea : S.admin.common.save}
      dirty={dirty}
      busy={busy}
      problem={problem}
      canSave={area === undefined || dirty}
      onSubmit={() => void submit()}
      onClose={() => {
        onClose(problem?.lost === true);
      }}
    >
      <div className="field">
        <label htmlFor={`${id}-n`}>{F.areaName}</label>
        <input
          id={`${id}-n`}
          value={name}
          placeholder={F.areaPlaceholder}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-e`}
          onChange={(e) => {
            setTyped(e.target.value);
            setError(null);
            setProblem(null);
            request.current = { key: newIdempotencyKey(), order: nextOrder };
          }}
        />
        {error !== null && (
          <span id={`${id}-e`} className="field-error" role="alert">
            {error}
          </span>
        )}
      </div>
    </FormPanel>
  );
}

/** What a table's panel does besides its form: its place in the area, its QR code, archiving it. */
interface TableTools {
  qr: TableQrState;
  /** The last thing said of the QR code or the order: said here, over the page. */
  note: Note | null;
  canUp: boolean;
  canDown: boolean;
  moving: boolean;
  onMove: (by: -1 | 1) => void;
  archive: () => Promise<void>;
}

/** A new table, or an open one: number and seats, order, QR code and archiving. */
function TablePanel({
  admin,
  table: now,
  areaId,
  nextOrder,
  taken,
  tools,
  reload,
  onSaved,
  onUnknown,
  onGone,
  onClose,
}: {
  admin: AdminContextValue;
  /** The open one; none for a new one. */
  table: Table | undefined;
  areaId: string;
  nextOrder: number;
  /** Is this label already a table of the place? */
  taken: (label: string) => boolean;
  tools?: TableTools;
  reload: () => void;
  /** `stay`: its code is on screen, and closing would lose it. */
  onSaved: (saved: Table, text: string, stay: boolean) => void;
  onUnknown: () => void;
  onGone: (text: string) => void;
  onClose: (unknown: boolean) => void;
}) {
  const { api, onExpired } = admin;
  const { busy, write } = useWrite(onExpired, reload);
  const [typed, setTyped] = useState<{ label?: string; seats?: string }>({});
  const [error, setError] = useState<{ field: 'label' | 'seats'; text: string } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [sending, setSending] = useState(false);
  /** Its code was made since the panel opened: only then is it shown. */
  const [made, setMade] = useState(false);
  const request = useRef({ key: newIdempotencyKey(), order: nextOrder });
  const archiveButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const table = useShownRow(
    now,
    (a, b) => a.label === b.label && (a.seats ?? null) === (b.seats ?? null),
    Object.keys(typed).length > 0,
    problem,
  );
  const was = { label: table?.label ?? '', seats: String(table?.seats ?? '') };
  const label = typed.label ?? was.label;
  const seats = typed.seats ?? was.seats;
  const dirty = label.trim() !== was.label || seats.trim() !== was.seats;
  const code = made && table !== undefined ? tools?.qr.codes.get(table.id) : undefined;
  const doubt = problem?.lost === true;
  const off = busy || doubt || sending || tools?.moving === true || tools?.qr.busy === true;
  const put = (next: { label?: string; seats?: string }) => {
    setTyped((now) => ({ ...now, ...next }));
    setError(null);
    setProblem(null);
    request.current = { key: newIdempotencyKey(), order: nextOrder };
  };

  async function submit() {
    const checked = checkLabel(label);
    const count = parseSeats(seats);
    if (!checked.ok) {
      setError({ field: 'label', text: F.labelError });
      return;
    }
    // Not for the same save again: the table that has the label may be this one, stored.
    if (!doubt && taken(checked.value)) {
      setError({ field: 'label', text: F.labelTaken(checked.value) });
      return;
    }
    if (!count.ok) {
      setError({ field: 'seats', text: F.seatsError });
      return;
    }
    setProblem(null);
    const failed = await write(async () => {
      if (table === undefined) {
        const row = await api.call('createTable', {
          body: {
            area_id: areaId,
            label: checked.value,
            sort_order: request.current.order,
            ...(count.value === null ? {} : { seats: count.value }),
          },
          idempotencyKey: request.current.key,
        });
        onSaved(row, F.tableAdded(row.label), false);
        return;
      }
      const path = { id: table.id };
      const body = { label: checked.value, seats: count.value };
      const saved = await sendEdit(
        doubt,
        () => api.call('updateTable', { path, body: { ...body, version: table.version } }),
        () => api.call('getTable', { path }),
        (row) => row.label === body.label && (row.seats ?? null) === body.seats,
      );
      setTyped({});
      onSaved(saved, F.tableSaved(saved.label), code !== undefined);
    });
    if (failed !== null && isGone(failed)) onGone(failed.text);
    else setProblem(failed);
  }

  const bad = (field: 'label' | 'seats') => error?.field === field;
  const wrong = (field: 'label' | 'seats') =>
    bad(field) && (
      <span id={`${id}-e`} className="field-error" role="alert">
        {error?.text}
      </span>
    );
  return (
    <FormPanel
      title={table === undefined ? F.addTable : F.tableName(table.label)}
      button={table === undefined ? F.addTable : S.admin.common.save}
      dirty={dirty || code !== undefined}
      busy={busy}
      locked={!busy && !doubt && off}
      problem={problem}
      canSave={table === undefined || dirty}
      startTyping={table === undefined}
      ask={
        code === undefined
          ? undefined
          : {
              title: F.qr.leaveTitle,
              text: dirty ? `${F.qr.leaveText} ${F.qr.leaveTyped}` : F.qr.leaveText,
              leave: F.qr.leave,
            }
      }
      onSubmit={() => void submit()}
      onClose={() => {
        onClose(doubt);
      }}
      extra={
        table !== undefined &&
        tools !== undefined && (
          <div className="stack admin-extra">
            <Notes note={tools.note} />
            <section className="stack" aria-labelledby={`${id}-q`}>
              <h3 id={`${id}-q`}>{F.qr.title}</h3>
              <TableQrPanel
                table={table}
                qr={tools.qr}
                disabled={busy || doubt || sending || tools.moving}
                shown={code}
                onMade={() => {
                  setMade(true);
                }}
              />
            </section>
            {archiving ? (
              <AskWrite
                title={F.archiveTableTitle(table.label)}
                body={F.archiveTableBody}
                locked={off && !sending}
                call={tools.archive}
                onExpired={onExpired}
                reload={reload}
                onBusy={setSending}
                onUnknown={onUnknown}
                onGone={onGone}
                onCancel={() => {
                  setArchiving(false);
                  // once its button is back
                  requestAnimationFrame(() => archiveButton.current?.focus());
                }}
              />
            ) : (
              <div className="admin-actions">
                {([-1, 1] as const).map((by) => {
                  const can = by === -1 ? tools.canUp : tools.canDown;
                  return (
                    <button
                      key={by}
                      type="button"
                      className="btn btn-outline"
                      // never `disabled`: the keyboard stays on it for the next step
                      aria-disabled={off || !can}
                      onClick={() => {
                        if (!off && can) tools.onMove(by);
                      }}
                    >
                      {by === -1 ? F.upWord : F.downWord}
                    </button>
                  );
                })}
                <button
                  type="button"
                  ref={archiveButton}
                  className="btn btn-outline"
                  disabled={off}
                  onClick={() => {
                    setArchiving(true);
                  }}
                >
                  {F.archiveTable}
                </button>
              </div>
            )}
          </div>
        )
      }
    >
      <div className="field">
        <label htmlFor={`${id}-l`}>{F.tableLabel}</label>
        <input
          id={`${id}-l`}
          value={label}
          aria-invalid={bad('label')}
          aria-describedby={bad('label') ? `${id}-e` : undefined}
          onChange={(e) => {
            put({ label: e.target.value });
          }}
        />
        {wrong('label')}
      </div>
      <div className="field">
        <label htmlFor={`${id}-s`}>{F.tableSeats}</label>
        <input
          id={`${id}-s`}
          inputMode="numeric"
          value={seats}
          aria-invalid={bad('seats')}
          aria-describedby={bad('seats') ? `${id}-e` : undefined}
          onChange={(e) => {
            put({ seats: e.target.value });
          }}
        />
        {wrong('seats')}
      </div>
    </FormPanel>
  );
}

type Panel = { area: Area | null } | { table: Table | null; areaId: string };

/**
 * Areas and tables (contract 3, "Floor and stations"): add, rename, reorder and archive, for
 * one location at a time. Every answer of the server replaces its row on screen, so the list
 * is what the server last said; a row that changed or vanished meanwhile reloads the lists.
 */
export function FloorAdmin({ admin }: { admin: AdminContextValue }) {
  const { api, locations, onExpired } = admin;
  const [place, setPlace] = useState(locations[0]?.id ?? '');
  useShowBranch(locations.find((l) => l.id === place)?.name);
  /** Said on the page, or in the table's panel while it is open. */
  const [note, setNote] = useState<Note | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  /** The area that asks to be archived. */
  const [asking, setAsking] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const { data, failed, reload, change } = useServerData<Data>(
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
  const { busy, write } = useWrite(onExpired, reload);
  const focusBack = useFocusReturn(asking, root);
  useFocusKept(
    panel === null
      ? null
      : 'area' in panel
        ? `edit-${panel.area?.id ?? 'new'}`
        : `table-${panel.table?.id ?? 'new'}`,
    root,
  );
  const qr = useTableQr({ api, place, onExpired, report: setNote });

  if (place === '') return <p className="notice">{S.admin.common.noPlace}</p>;

  const areas = orderedAreas(
    (data?.areas ?? []).filter((a) => a.location_id === place && a.is_active !== false),
  );
  const areaIds = new Set(areas.map((a) => a.id));
  const tables = (data?.tables ?? []).filter(
    (t) => areaIds.has(t.area_id) && t.is_active !== false,
  );
  const tablesOf = (areaId: string) => orderedTables(tables.filter((t) => t.area_id === areaId));

  const open = (what: Panel) => () => {
    setNote(null);
    setAsking(null);
    setPanel(what);
  };
  const gone = (text: string) => {
    setNote({ text, tone: 'error' });
    setPanel(null);
    setAsking(null);
  };
  const unknown = () => {
    setNote({ text: S.admin.common.leftUnknown, tone: 'error' });
    reload();
  };
  const closed = (lost: boolean) => {
    setPanel(null);
    setNote(null);
    if (lost) unknown();
  };
  const off = busy || archiving || qr.busy;

  /** Moves a row: one write per row that changes its number, and the list as the server has it. */
  async function move<T extends Area | Table>(
    rows: readonly T[],
    row: T,
    by: -1 | 1,
    send: (row: T, order: number) => Promise<void>,
    done: string,
  ) {
    setNote(null);
    const problem = await write(
      async () => {
        for (const m of moveInOrder(rows, row.id, by)) {
          const one = rows.find((r) => r.id === m.id);
          if (one !== undefined) await send(one, m.sort_order);
        }
        setNote({ text: done, tone: 'ok' });
      },
      { reload: true },
    );
    if (problem !== null)
      setNote({ text: problem.lost ? F.moveUnknown : problem.text, tone: 'error' });
  }

  const moveArea = (area: Area, by: -1 | 1) =>
    move(
      areas,
      area,
      by,
      async (row, order) => {
        const saved = await api.call('updateArea', {
          path: { id: row.id },
          body: { sort_order: order, version: row.version },
        });
        change((d) => ({ ...d, areas: replaceRow(d.areas, saved) }));
      },
      F.areaMoved(area.name),
    );

  const moveTable = (table: Table, by: -1 | 1) =>
    move(
      tablesOf(table.area_id),
      table,
      by,
      async (row, order) => {
        const saved = await api.call('updateTable', {
          path: { id: row.id },
          body: { sort_order: order, version: row.version },
        });
        change((d) => ({ ...d, tables: replaceRow(d.tables, saved) }));
      },
      F.tableMoved(table.label),
    );

  const archiveArea = async (area: Area) => {
    await api.call('archiveArea', { path: { id: area.id } });
    change((d) => ({ ...d, areas: dropRow(d.areas, area.id) }));
    toast.success(F.areaArchived(area.name));
    focusBack(`archive-${area.id}`);
    setAsking(null);
  };

  const archiveTable = async (table: Table) => {
    await api.call('archiveTable', { path: { id: table.id } });
    change((d) => ({ ...d, tables: dropRow(d.tables, table.id) }));
    toast.success(F.tableArchived(table.label));
    closed(false);
  };

  const tablePanel = (at: { table: Table | null; areaId: string }) => {
    // As the list has it now; one that left the list keeps its panel, and the save says it is gone.
    const table = tables.find((t) => t.id === at.table?.id) ?? at.table ?? undefined;
    const mine = tablesOf(at.areaId);
    const index = mine.findIndex((t) => t.id === table?.id);
    return (
      <TablePanel
        admin={admin}
        table={table}
        areaId={at.areaId}
        nextOrder={nextSortOrder(mine)}
        taken={(label) => labelTaken(tables, label, table?.id)}
        {...(table === undefined
          ? {}
          : {
              tools: {
                qr,
                note,
                canUp: index > 0,
                canDown: index >= 0 && index < mine.length - 1,
                moving: busy,
                onMove: (by) => void moveTable(table, by),
                archive: () => archiveTable(table),
              },
            })}
        reload={reload}
        onSaved={(saved, text, stay) => {
          change((d) => ({ ...d, tables: replaceRow(d.tables, saved) }));
          if (stay) setNote({ text, tone: 'ok' });
          else {
            toast.success(text);
            closed(false);
          }
        }}
        onUnknown={unknown}
        onGone={gone}
        onClose={closed}
      />
    );
  };

  return (
    <div className="stack admin-screen" ref={root} tabIndex={-1}>
      <div className="admin-bar">
        <LocationPicker
          locations={locations}
          value={place}
          disabled={off}
          onChange={(id) => {
            setPlace(id);
            setNote(null);
            setAsking(null);
          }}
        />
        {data !== null && (
          <>
            <PrintCodes qr={qr} areas={areas} tables={tables} disabled={busy || archiving} />
            <button
              type="button"
              className="btn btn-primary"
              disabled={off}
              onClick={open({ area: null })}
            >
              <Icon name="plus" />
              {F.addArea}
            </button>
          </>
        )}
      </div>
      {!(panel !== null && 'table' in panel && panel.table !== null) && <Notes note={note} />}
      <QrStatus qr={qr} />
      <LoadFailed failed={failed} onRetry={reload} />
      {/* The list does not wait for the QR status. The status line and the print button have their
          place from the first render (invisible until the status answers), and a reload of the
          status keeps its last answer: nothing moves under a tap. */}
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
            const headingId = `area-${area.id}`;
            return (
              <section key={area.id} className="admin-area" aria-labelledby={headingId}>
                <div className="admin-area-head">
                  <h2 id={headingId} className="admin-area-name">
                    {area.name}
                  </h2>
                  <span className="tablet-meta">{F.tables(mine.length)}</span>
                  {asking !== area.id && (
                    <RowActions
                      idKey={area.id}
                      what={area.name}
                      canUp={index > 0}
                      canDown={index < areas.length - 1}
                      disabled={off}
                      onUp={() => void moveArea(area, -1)}
                      onDown={() => void moveArea(area, 1)}
                      onEdit={open({ area })}
                      onArchive={() => {
                        setNote(null);
                        setAsking(area.id);
                      }}
                    />
                  )}
                </div>
                {asking === area.id && (
                  <AskWrite
                    title={F.archiveAreaTitle(area.name)}
                    body={F.archiveAreaBody}
                    locked={busy || qr.busy}
                    call={() => archiveArea(area)}
                    onExpired={onExpired}
                    reload={reload}
                    onBusy={setArchiving}
                    onUnknown={unknown}
                    onGone={gone}
                    onCancel={() => {
                      focusBack(`archive-${area.id}`);
                      setAsking(null);
                    }}
                  />
                )}
                <ul className="table-tiles">
                  {mine.map((table) => (
                    <li key={table.id} className="table-tile">
                      <button
                        type="button"
                        id={`table-${table.id}`}
                        disabled={off}
                        onClick={open({ table, areaId: area.id })}
                      >
                        <b>
                          <span className="sr-only">
                            {F.tableName(table.label).slice(0, -table.label.length)}
                          </span>
                          {table.label}
                        </b>
                        {typeof table.seats === 'number' && (
                          <span className="tablet-meta">{F.seats(table.seats)}</span>
                        )}
                      </button>
                    </li>
                  ))}
                  <li className="table-tile table-tile-new">
                    <button
                      type="button"
                      disabled={off}
                      onClick={open({ table: null, areaId: area.id })}
                    >
                      <Icon name="plus" />
                      {F.addTable}
                    </button>
                  </li>
                </ul>
              </section>
            );
          })}
        </>
      )}
      {panel !== null &&
        ('area' in panel ? (
          <AreaPanel
            admin={admin}
            area={areas.find((a) => a.id === panel.area?.id) ?? panel.area ?? undefined}
            place={place}
            nextOrder={nextSortOrder(areas)}
            reload={reload}
            onSaved={(saved, text) => {
              change((d) => ({ ...d, areas: replaceRow(d.areas, saved) }));
              toast.success(text);
              closed(false);
            }}
            onGone={gone}
            onClose={closed}
          />
        ) : (
          tablePanel(panel)
        ))}
    </div>
  );
}
