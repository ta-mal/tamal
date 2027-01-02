import type { FacturaRequest } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { localDb } from '../../../local/store';
import { type DayRule, readDayRule } from '../../../local/storedLocation';
import type { CajaStamp } from '../../../local/shiftDay';
import { useTabletErp } from '../../../shell/tabletErp';
import { Sheet } from '../floor/FloorSheet';
import { FACTURA_ES as F } from '../facturaStrings';
import { usePosContext } from '../PosContext';
import {
  facturaExtra,
  facturaTitle,
  markDoneRow,
  mayReadFacturas,
  readFacturas,
} from './pendingFacturas';
import { useCajaStamps } from './ShiftHead';
import '../orderSheet.css';
import '../factura.css';

/** The words of when it was asked: "Pidió Ana · 14:05", the date first when not today. */
function askedLine(row: FacturaRequest, stamp: CajaStamp | null): string {
  const when =
    stamp === null ? '' : stamp.date === null ? stamp.time : `${stamp.date} ${stamp.time}`;
  if (row.requested_by_name === null) return when === '' ? '' : F.askedAt(when);
  return when === '' ? `Pidió ${row.requested_by_name}` : F.askedBy(row.requested_by_name, when);
}

/**
 * Caja's line. Hidden at none; when the read failed it says so, so an offline manager never reads
 * "none pending" (docs/tamal/08-pos-design.md section 5.4).
 */
export function FacturasRow({
  count,
  failed,
  onOpen,
}: {
  count: number;
  failed: boolean;
  onOpen: () => void;
}) {
  if (failed && count === 0) {
    return (
      <p className="pos-field-error" role="alert" data-testid="facturas-row-failed">
        {F.readFailed}
      </p>
    );
  }
  if (count === 0) return null;
  return (
    <button
      type="button"
      className="btn btn-outline btn-pos cash-factura-row"
      data-testid="facturas-row"
      onClick={onOpen}
    >
      {F.pendingRow(count)}
    </button>
  );
}

/** The sheet's list, from props alone. */
export function FacturasList({
  rows,
  failed,
  failedDone,
  stampOf,
  onDone,
  onClose,
}: {
  rows: readonly FacturaRequest[];
  failed: boolean;
  failedDone: boolean;
  stampOf: (iso: string) => CajaStamp | null;
  /** Left out when this tablet cannot mark one (no PIN session): no "Hecha" button. */
  onDone?: ((id: string) => void) | undefined;
  onClose: () => void;
}) {
  return (
    <Sheet title={F.pendingTitle} onClose={onClose}>
      <div data-testid="facturas-sheet">
        {failed && (
          <p className="pos-field-error" role="alert" data-testid="facturas-failed">
            {F.readFailed}
          </p>
        )}
        {failedDone && (
          <p className="pos-field-error" role="alert">
            {F.doneFailed}
          </p>
        )}
        {rows.length === 0 && !failed && <p className="pos-field-hint">{F.none}</p>}
        <ul className="pos-factura-list">
          {rows.map((row) => {
            const extra = facturaExtra(row);
            return (
              <li key={row.id} className="pos-factura-item" data-testid="factura-item">
                <p className="pos-factura-title">{facturaTitle(row)}</p>
                <p>{row.rfc}</p>
                <p>{row.email}</p>
                {row.name !== null && <p>{row.name}</p>}
                {extra !== null && <p className="pos-factura-meta">{extra}</p>}
                <p className="pos-factura-meta">{askedLine(row, stampOf(row.requested_at))}</p>
                {row.flags.includes('rfc_invalid') && (
                  <p className="pos-factura-review">{F.review}</p>
                )}
                {/* TM-2325: the check's other requests ride on this row; Hecha closes them too. */}
                {(row.repeat_ids?.length ?? 0) > 0 && (
                  <p className="pos-factura-meta" data-testid="factura-repeated">
                    {F.repeated((row.repeat_ids?.length ?? 0) + 1)}
                  </p>
                )}
                {row.data_differs === true && (
                  <p className="pos-factura-review" data-testid="factura-differs">
                    {F.differs}
                  </p>
                )}
                {onDone !== undefined && (
                  <button
                    type="button"
                    className="btn btn-primary btn-pos"
                    data-testid="factura-done"
                    onClick={() => {
                      onDone(row.id);
                    }}
                  >
                    {F.done}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Sheet>
  );
}

/**
 * Caja's line "Facturas pendientes: 2" and its list, for a person who may reopen. Read online
 * with the PIN session's client when Caja opens and after each "Hecha"; hidden at none, and
 * saying so when the read fails; never stored on the tablet.
 */
export function FacturasPending() {
  const pos = usePosContext();
  const erp = useTabletErp();
  const allowed = pos !== null && mayReadFacturas(pos.permissions);
  const api = erp?.api ?? null;
  const locationId = erp?.location.id ?? null;
  const [rows, setRows] = useState<readonly FacturaRequest[]>([]);
  const [failed, setFailed] = useState(false);
  const [failedDone, setFailedDone] = useState(false);
  const [open, setOpen] = useState(false);
  const [rule, setRule] = useState<DayRule | null>(null);
  const stampOf = useCajaStamps(rule);
  useEffect(() => {
    if (!allowed || api === null || locationId === null) {
      setRows([]);
      return;
    }
    let stopped = false;
    void readFacturas(api, locationId).then((read) => {
      if (stopped) return;
      setFailed(read === null);
      setRows(read ?? []);
    });
    return () => {
      stopped = true;
    };
  }, [allowed, api, locationId]);
  useEffect(() => {
    if (!allowed) return;
    let stopped = false;
    void localDb()
      .then(readDayRule)
      .then(
        (found) => {
          if (!stopped) setRule(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [allowed]);
  if (!allowed) return null;
  const markDone = pos.markFacturaDone;
  const session = pos.pinSession;
  const done =
    markDone === undefined || session === undefined
      ? undefined
      : (id: string) => {
          setFailedDone(false);
          void markDoneRow(markDone, session, id, rows).then((left) => {
            if (left === null) {
              setFailedDone(true);
              return;
            }
            setRows(left);
            if (api === null || locationId === null) return;
            void readFacturas(api, locationId).then((read) => {
              if (read !== null) setRows(read);
            });
          });
        };
  return (
    <>
      <FacturasRow
        count={rows.length}
        failed={failed}
        onOpen={() => {
          setOpen(true);
        }}
      />

      {open && (
        <FacturasList
          rows={rows}
          failed={failed}
          failedDone={failedDone}
          stampOf={stampOf}
          onDone={done}
          onClose={() => {
            setOpen(false);
            setFailedDone(false);
          }}
        />
      )}
    </>
  );
}
