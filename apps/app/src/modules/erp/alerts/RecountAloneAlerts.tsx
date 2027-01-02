import { useEffect, useState } from 'react';
import type { ApiClient } from '@tamal/api-client';
import { readStaffNames } from '../../admin/soldOutPeople';
import { ALERTS_ES as T } from './alertsStrings';
import { aloneRows, type AloneRow } from './recountAloneView';

/** The days Alertas looks back, as "Cortes anteriores" does. */
const DAYS = 7;

/**
 * TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): Alertas lists for
 * the owner each corte of the last 7 days that a manager counted again with her own PIN because
 * no other manager with a PIN was at the location. Information, like "Agotados ahora": nothing to
 * mark as seen. Read from the server's closed shifts (`GET /v1/closed-shifts`, whoever reads
 * reports gets every one of the location); an account that may not, or a failed read, shows
 * nothing rather than a false "none".
 */
export function RecountAloneAlerts({ api, place }: { api: ApiClient; place: string }) {
  const [rows, setRows] = useState<AloneRow[] | null>(null);
  useEffect(() => {
    const run = { stopped: false };
    const start = new Date(Date.now() - DAYS * 86_400_000).toISOString().slice(0, 10);
    void (async () => {
      try {
        const query = { start, limit: 20, ...(place === '' ? {} : { location_id: place }) };
        const [closed, names] = await Promise.all([
          api.listAll('listClosedShifts', { query }),
          readStaffNames(api),
        ]);
        if (!run.stopped) setRows(aloneRows(closed, names));
      } catch {
        if (!run.stopped) setRows(null);
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, place]);

  if (rows === null || rows.length === 0) return null;
  return (
    <section className="alert-out" aria-label={T.recontados} data-testid="alert-recount-alone">
      <h2 className="alert-out-title">{T.recontados}</h2>
      <ul>
        {rows.map((row) => (
          <li key={row.key} className="alert-out-row">
            <b>{row.line}</b>
            <small>{row.detail}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
