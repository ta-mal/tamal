import { ApiError, type FacturaRequest, type PinSession } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FACTURA_ES as F } from '../facturaStrings';
import { PosContext, type PosContextValue } from '../PosContext';
import { TabletErpContext } from '../../../shell/tabletErp';
import { FacturasList, FacturasPending, FacturasRow } from './FacturasPending';
import {
  facturaExtra,
  facturaTitle,
  markDoneRow,
  mayReadFacturas,
  readFacturas,
} from './pendingFacturas';

const SESSION = { id: 'session-1' } as unknown as PinSession;
const row = (id: string, extra: Partial<FacturaRequest> = {}): FacturaRequest => ({
  id,
  location_id: 'loc',
  order_id: `order-${id}`,
  check_id: null,
  folio: 'A-0012',
  table_label: 'T1',
  total: 36975,
  rfc: 'EKU9003173C9',
  email: 'guest@taqueria.example',
  name: null,
  postal_code: null,
  tax_regime: null,
  requested_at: '2026-12-28T20:05:00Z',
  requested_by: 'ana',
  requested_by_name: 'Ana',
  flags: [],
  status: 'pending',
  done_at: null,
  done_by_name: null,
  ...extra,
});

const stamp = () => ({ date: null, time: '14:05' });
const list = (rows: FacturaRequest[], done?: (id: string) => void) =>
  renderToStaticMarkup(
    <FacturasList
      rows={rows}
      failed={false}
      failedDone={false}
      stampOf={stamp}
      onDone={done}
      onClose={() => undefined}
    />,
  );

describe('"Facturas pendientes" in Caja (#1904)', () => {
  it('is for who may reopen, and nothing is drawn for anyone else', () => {
    expect(mayReadFacturas(['pos.reopen'])).toBe(true);
    expect(mayReadFacturas(['pos.pay', 'pos.sell'])).toBe(false);
    const withContext = (permissions: PosContextValue['permissions']) =>
      renderToStaticMarkup(
        <PosContext.Provider value={{ permissions } as PosContextValue}>
          <TabletErpContext.Provider value={null}>
            <FacturasPending />
          </TabletErpContext.Provider>
        </PosContext.Provider>,
      );
    expect(withContext(['pos.pay'])).toBe('');
  });

  it('lists a row as the design says: table, folio, total, data, who and when', () => {
    const markup = list([
      row('1', {
        name: 'Taqueria Example',
        postal_code: '44100',
        tax_regime: '601',
        flags: ['rfc_invalid'],
      }),
    ]);
    expect(markup).toContain('Mesa T1 · A-0012 · $369.75');
    expect(markup).toContain('EKU9003173C9');
    expect(markup).toContain('guest@taqueria.example');
    expect(markup).toContain('Taqueria Example');
    expect(markup).toContain('CP 44100 · 601 General de Ley Personas Morales');
    expect(markup).toContain('Pidió Ana · 14:05');
    expect(markup).toContain(F.review);
    expect(facturaTitle(row('2', { table_label: null, folio: null, total: null }))).toBe(
      F.unknownOrder,
    );
    expect(facturaExtra(row('3'))).toBeNull();
  });

  it('says "RFC por revisar" only when the server flagged it', () => {
    expect(list([row('1')])).not.toContain(F.review);
  });

  it('has a "Hecha" button only when this tablet can mark one, and says none when empty', () => {
    expect(list([row('1')], () => undefined)).toContain('data-testid="factura-done"');
    expect(list([row('1')])).not.toContain('data-testid="factura-done"');
    expect(list([])).toContain(F.none);
  });

  it('shows the Caja line: the count, or the failure (never "none pending" when it cannot read)', () => {
    const line = (count: number, failed: boolean) =>
      renderToStaticMarkup(<FacturasRow count={count} failed={failed} onOpen={() => undefined} />);
    expect(line(2, false)).toContain(F.pendingRow(2));
    expect(line(2, false)).toContain('data-testid="facturas-row"');
    expect(line(0, false)).toBe('');
    const unread = line(0, true);
    expect(unread).toContain(F.readFailed);
    expect(unread).toContain('data-testid="facturas-row-failed"');
    expect(unread).toContain('role="alert"');
  });

  it('says the list could not be read', () => {
    const markup = renderToStaticMarkup(
      <FacturasList
        rows={[]}
        failed
        failedDone={false}
        stampOf={stamp}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain(F.readFailed);
    expect(markup).not.toContain(F.none);
  });

  it('reads the pending ones of the paired location, oldest first as the server sends them', async () => {
    const asked: unknown[] = [];
    const api = {
      call: (name: string, args: unknown) => {
        asked.push([name, args]);
        return Promise.resolve({
          items: [row('1'), row('2', { status: 'done' })],
          next_cursor: null,
        });
      },
    };
    const found = await readFacturas(api as never, 'loc');
    expect(found?.map((r) => r.id)).toEqual(['1']);
    expect(asked[0]).toEqual([
      'listFacturaRequests',
      { query: { location_id: 'loc', status: 'pending', limit: 200 } },
    ]);
  });

  it('a read failure is null, never a throw', async () => {
    const api = { call: () => Promise.reject(new Error('offline')) };
    expect(await readFacturas(api as never, 'loc')).toBeNull();
  });

  it('"Hecha" calls done with the PIN session and the row leaves; a failure keeps it', async () => {
    const calls: [string, PinSession][] = [];
    const rows = [row('1'), row('2')];
    const left = await markDoneRow(
      (id, session) => {
        calls.push([id, session]);
        return Promise.resolve(row(id, { status: 'done' }));
      },
      SESSION,
      '1',
      rows,
    );
    expect(calls).toEqual([['1', SESSION]]);
    expect(left?.map((r) => r.id)).toEqual(['2']);
    const failed = await markDoneRow(
      () =>
        Promise.reject(
          new ApiError({
            operation: 'markFacturaRequestDone',
            code: 'forbidden',
            status: 403,
            message: 'x',
            messageEs: 'x',
          }),
        ),
      SESSION,
      '2',
      rows,
    );
    expect(failed).toBeNull();
  });
});

describe('one row per check (TM-2325)', () => {
  it('says how many times the check was asked and when another ask gave other data', () => {
    const folded = list([row('1', { repeat_ids: ['2', '3', '4'], data_differs: true })]);
    expect(folded).toContain(F.repeated(4));
    expect(folded).toContain('Pedida 4 veces');
    expect(folded).toContain(F.differs);
    expect(folded).toContain('Datos distintos, revisa');
    expect(folded.match(/data-testid="factura-item"/g)).toHaveLength(1);
  });

  it('says nothing more for a check asked once, or by an older server without the fields', () => {
    const once = list([row('1', { repeat_ids: [], data_differs: false }), row('5')]);
    expect(once).not.toContain('Pedida');
    expect(once).not.toContain(F.differs);
  });
});
