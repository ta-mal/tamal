import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  type ApiClient,
  type Area,
  isApiError,
  newIdempotencyKey,
  type Table,
  type TablePayToken,
} from '@tamal/api-client';
import { Qr } from '../../manager/Qr';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { ConfirmArchive, type Note, useRunner } from './kit';
import { domainOf, type PayState, payStateOf, qrLoadProblem, sheetPlan, stickers } from './tableQr';

const F = S.admin.floor;
const Q = F.qr;

/**
 * The QR codes of the tables (pay at the table). A table's token is a secret, like the password
 * of its bill: the server shows it once, when it is made, so the codes live only in this
 * hook's memory. They are never written to storage, logged or put in a URL, and they go when
 * the screen closes or the location changes.
 */
export function useTableQr({
  api,
  place,
  onExpired,
  report,
}: {
  api: ApiClient;
  place: string;
  onExpired: () => void;
  report: (note: Note | null) => void;
}) {
  // The answer is kept while it is asked again (a reload), so the line, the print button and
  // the tables' buttons do not vanish and come back under the manager's finger; it is only
  // used for the location it was answered for.
  const [answer, setAnswer] = useState<{
    place: string;
    pay: PayState;
    live: ReadonlySet<string>;
  } | null>(null);
  const state = answer?.place === place ? answer : null;
  const [failed, setFailed] = useState<string | null>(null);
  // The status is being asked (again). With `failed`, it makes the kept answer "stale": the
  // buttons that plan from it are disabled (never hidden, so nothing moves) until it is fresh.
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [codes, setCodes] = useState<ReadonlyMap<string, TablePayToken>>(new Map());
  const reload = useCallback(() => {
    setRefreshing(true);
    setAttempt((n) => n + 1);
  }, []);
  const { busy, run } = useRunner(onExpired, reload);
  /** The location now on screen; `null` once the screen is gone. */
  const current = useRef<string | null>(place);
  useEffect(() => {
    current.current = place;
    return () => {
      current.current = null;
    };
  }, [place]);

  // A new location: its tables' codes are not these.
  useEffect(() => {
    setCodes(new Map());
  }, [place]);

  useEffect(() => {
    if (place === '') return;
    const live = { on: true };
    setFailed(null);
    setRefreshing(true);
    void (async () => {
      try {
        // Only the flag, with `catalog.read`: a manager has no `settings.manage` (#900).
        const status = await api.call('getQrPayStatus', { path: { id: place } });
        const pay = payStateOf(status.qr_pay_enabled);
        // The tools stay while it is off: the first codes are made before it is turned on (#901).
        const rows = await api.listAll('listTablePayTokens', { path: { id: place } });
        if (live.on) {
          setAnswer({ place, pay, live: new Set(rows.map((r) => r.table_id)) });
          setRefreshing(false);
        }
      } catch (error) {
        if (!live.on) return;
        setRefreshing(false);
        if (isApiError(error) && error.status === 401) onExpired();
        else {
          // The line keeps room for the usual text only: a longer server message would push the list.
          setFailed(
            isApiError(error) && !error.unreachable
              ? qrLoadProblem(error.messageEs, Q.loadError)
              : Q.loadError,
          );
        }
      }
    })();
    return () => {
      live.on = false;
    };
  }, [api, place, attempt, onExpired]);

  async function act(call: () => Promise<void>) {
    report(null);
    const problem = await run(call);
    if (problem !== null) report({ text: problem, tone: 'error' });
    return problem === null;
  }

  async function makeOne(table: Table): Promise<void> {
    const at = place;
    // A new key each time: a rotation is a new decision, never the replay of an old answer.
    const code = await api.call('createTablePayToken', {
      path: { id: at, tableId: table.id },
      idempotencyKey: newIdempotencyKey(),
    });
    // The screen moved to another location (or closed) meanwhile: keep nothing, stop the run.
    if (current.current !== at) throw new Error('moved');
    // A code that is not an https address is never drawn.
    if (domainOf(code.url) === '') throw new Error('bad address');
    setCodes((c) => new Map(c).set(table.id, code));
    setAnswer((s) => (s === null ? s : { ...s, live: new Set(s.live).add(table.id) }));
  }

  return {
    pay: state?.pay ?? null,
    live: state?.live ?? new Set<string>(),
    codes,
    failed,
    /** The kept answer may be out of date (being asked again, or the asking failed). */
    stale: refreshing || failed !== null,
    busy,
    reload,
    /** Makes a table's code (the first one, or a rotation: the earlier one dies at once). */
    make: (table: Table, rotation: boolean) =>
      act(async () => {
        await makeOne(table);
        const what = F.tableName(table.label);
        report({ text: rotation ? Q.rotated(what) : Q.made(what), tone: 'ok' });
      }),
    revoke: (table: Table) =>
      act(async () => {
        await api.call('revokeTablePayToken', { path: { id: place, tableId: table.id } });
        setCodes((c) => {
          const next = new Map(c);
          next.delete(table.id);
          return next;
        });
        setAnswer((s) => {
          if (s === null) return s;
          const live = new Set(s.live);
          live.delete(table.id);
          return { ...s, live };
        });
        report({ text: Q.revoked(F.tableName(table.label)), tone: 'ok' });
      }),
    /** Makes the codes the sheet lacks, one after the other; stops at the first problem. */
    makeMissing: (missing: readonly Table[]) =>
      act(async () => {
        for (const table of missing) await makeOne(table);
      }),
  };
}

export type TableQrState = ReturnType<typeof useTableQr>;

/** Says whether pay at the table is on for the location. */
export function QrStatus({ qr }: { qr: TableQrState }) {
  // The line's place is kept from the first render: invisible copies of everything it may
  // show (on, off, an error with its retry button) lie in one grid cell, so the cell is as
  // tall as the tallest and what arrives, or is replaced by an error, changes nothing below.
  return (
    <div className="qr-slot">
      {/* The copies are drawn from `data-ghost` by CSS, so they are no text in the page. */}
      <p className="qr-status notice qr-reserved qr-ghost" aria-hidden="true" data-ghost={Q.on} />
      <p className="qr-status notice qr-reserved qr-ghost" aria-hidden="true" data-ghost={Q.off} />
      <div className="qr-failed qr-reserved" aria-hidden="true">
        <p className="notice qr-ghost" data-ghost={Q.loadError} />
        <button
          type="button"
          className="btn btn-outline qr-ghost"
          data-ghost={S.admin.common.retry}
          tabIndex={-1}
          disabled
        />
      </div>
      {qr.failed !== null ? (
        <div className="qr-failed">
          <p className="notice notice-error" role="alert">
            {qr.failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={qr.reload}>
            {S.admin.common.retry}
          </button>
        </div>
      ) : (
        qr.pay !== null && (
          <p className={`qr-status notice${qr.pay === 'on' ? ' notice-ok' : ''}`} role="status">
            {qr.pay === 'on' ? Q.on : Q.off}
          </p>
        )
      )}
    </div>
  );
}

/** Is the QR tool shown? Always once we know: turning pay on needs the codes made first (#901). */
export const qrShown = (qr: TableQrState) => qr.pay !== null;

/** The place of a table's "Código QR" button until the status is known (invisible, no tap). */
export function QrButtonSlot() {
  return (
    <button
      type="button"
      className="btn btn-outline qr-reserved"
      aria-hidden="true"
      tabIndex={-1}
      disabled
    >
      {Q.button}
    </button>
  );
}

/**
 * May the keyboard be sent back to `target`? Only when it is on the page itself (a button that
 * was disabled or removed drops it there), never when the person moved it somewhere else.
 */
export function focusIsLost(target: HTMLElement | null): boolean {
  if (target === null) return false;
  const now = document.activeElement;
  return now === null || now === document.body || now === target;
}

/** One table's code: the QR, a new one, or turning it off. */
export function TableQrPanel({
  table,
  qr,
  disabled,
  onClose,
}: {
  table: Table;
  qr: TableQrState;
  disabled: boolean;
  onClose: () => void;
}) {
  const [asking, setAsking] = useState<'rotate' | 'revoke' | null>(null);
  const rotateButton = useRef<HTMLButtonElement>(null);
  const revokeButton = useRef<HTMLButtonElement>(null);
  const code = qr.codes.get(table.id);
  const live = qr.live.has(table.id);
  const what = F.tableWhat(table.label);
  const name = F.tableName(table.label);
  const off = disabled || qr.busy || qr.stale;
  // Where the keyboard goes back to once a question or a write is over. A refused write asks
  // the status again, and the buttons are off until it answers (a disabled button cannot take
  // focus, and the page would get it), so the focus waits for them to come back.
  const [back, setBack] = useState<'rotate' | 'revoke' | null>(null);
  const done = (to: 'rotate' | 'revoke') => {
    setAsking(null);
    setBack(to);
  };
  useEffect(() => {
    if (back === null || asking !== null || off) return;
    // The revoke button is gone when the code is (nothing to revoke any more).
    const target =
      back === 'revoke' ? (revokeButton.current ?? rotateButton.current) : rotateButton.current;
    if (focusIsLost(target)) target?.focus();
    setBack(null);
  }, [back, asking, off]);
  async function yes(kind: 'rotate' | 'revoke') {
    const ok = kind === 'rotate' ? await qr.make(table, true) : await qr.revoke(table);
    if (kind === 'revoke' && ok) onClose();
    else done(kind);
  }
  return (
    <div className="table-qr" id={`qr-${table.id}`}>
      {code !== undefined ? (
        <>
          <div className="table-qr-code">
            <Qr text={code.url} label={Q.codeOf(what)} />
          </div>
          <div className="table-qr-side stack">
            <p className="tablet-name">{name}</p>
            <p className="table-qr-domain">{domainOf(code.url)}</p>
          </div>
        </>
      ) : (
        <p className="hint">{live ? Q.hidden : Q.none}</p>
      )}
      {asking === null ? (
        <div className="admin-actions">
          <button
            type="button"
            ref={rotateButton}
            className="btn btn-outline"
            disabled={off}
            onClick={() => {
              if (live) setAsking('rotate');
              else
                void qr.make(table, false).then(() => {
                  done('rotate');
                });
            }}
          >
            {qr.busy && <Spinner />}
            {live ? Q.rotate : Q.make}
          </button>
          {live && (
            <button
              type="button"
              ref={revokeButton}
              className="btn btn-outline"
              disabled={off}
              onClick={() => {
                setAsking('revoke');
              }}
            >
              {Q.revoke}
            </button>
          )}
        </div>
      ) : asking === 'rotate' ? (
        <ConfirmArchive
          title={Q.rotateTitle}
          body={Q.rotateBody}
          yes={Q.rotateYes}
          busy={qr.busy}
          onYes={() => void yes('rotate')}
          onCancel={() => {
            done('rotate');
          }}
        />
      ) : (
        <ConfirmArchive
          title={Q.revokeTitle(name)}
          body={Q.revokeBody}
          yes={Q.revokeYes}
          busy={qr.busy}
          onYes={() => void yes('revoke')}
          onCancel={() => {
            done('revoke');
          }}
        />
      )}
    </div>
  );
}

/** The sheet of stickers, one per table, over the screen; the browser prints only this. */
function QrSheet({ list, onClose }: { list: ReturnType<typeof stickers>; onClose: () => void }) {
  const id = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const root = document.getElementById('root');
    document.body.classList.add('printing-qr');
    root?.setAttribute('inert', '');
    closeButton.current?.focus();
    // On the document: after the browser's print dialog the focus may rest on the page itself.
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('keydown', escape);
      document.body.classList.remove('printing-qr');
      root?.removeAttribute('inert');
    };
  }, []);
  return createPortal(
    <div className="qr-sheet" role="dialog" aria-modal="true" aria-labelledby={id}>
      <div className="qr-sheet-bar">
        <h2 id={id}>{Q.printTitle}</h2>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            window.print();
          }}
        >
          {Q.printNow}
        </button>
        <button type="button" ref={closeButton} className="btn btn-outline" onClick={onClose}>
          {Q.close}
        </button>
        <p className="hint qr-sheet-hint">{Q.printHint}</p>
      </div>
      {list.length === 0 ? (
        <p>{Q.noTables}</p>
      ) : (
        <ul className="qr-stickers">
          {list.map(({ table, code }) => (
            <li key={table.id} className="qr-sticker">
              <p className="qr-sticker-name">{F.tableName(table.label)}</p>
              <Qr text={code.url} label={Q.codeOf(F.tableWhat(table.label))} />
              <p className="qr-sticker-help">{Q.instruction}</p>
              <p className="qr-sticker-domain">{domainOf(code.url)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>,
    document.body,
  );
}

/** "Imprimir códigos": makes the codes the sheet lacks (asking first when that kills a sticker). */
export function PrintCodes({
  qr,
  areas,
  tables,
  disabled,
}: {
  qr: TableQrState;
  areas: readonly Area[];
  tables: readonly Table[];
  disabled: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !open) trigger.current?.focus();
    was.current = open;
  }, [open]);
  // The keyboard goes back to the button once the question or a refused write is over; while
  // the status is asked again the button is off and cannot take it (the page would).
  const [back, setBack] = useState(false);
  const off = disabled || qr.busy || qr.stale;
  useEffect(() => {
    if (!back || asking || open || off) return;
    if (focusIsLost(trigger.current)) trigger.current?.focus();
    setBack(false);
  }, [back, asking, open, off]);
  const held = new Set(qr.codes.keys());
  const plan = sheetPlan(tables, held, qr.live);
  async function go() {
    setAsking(false);
    const missing = tables.filter((t) => plan.make.includes(t.id));
    if (missing.length === 0 || (await qr.makeMissing(missing))) setOpen(true);
    else setBack(true);
  }
  if (tables.length === 0) return null;
  // Not answered yet: the button's place is kept, invisible and out of reach.
  if (qr.pay === null) {
    return (
      <button
        type="button"
        className="btn btn-outline qr-reserved"
        aria-hidden="true"
        tabIndex={-1}
        disabled
      >
        {Q.print}
      </button>
    );
  }
  return (
    <>
      {asking ? (
        <ConfirmArchive
          title={Q.printAsk(plan.replaces)}
          body={Q.printHint}
          yes={Q.printYes}
          busy={qr.busy}
          onYes={() => void go()}
          onCancel={() => {
            setAsking(false);
            setBack(true);
          }}
        />
      ) : (
        <button
          type="button"
          ref={trigger}
          className="btn btn-outline"
          disabled={off}
          onClick={() => {
            if (plan.replaces > 0) setAsking(true);
            else void go();
          }}
        >
          {qr.busy && <Spinner />}
          {Q.print}
        </button>
      )}
      {open && (
        <QrSheet
          list={stickers(areas, tables, qr.codes)}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
