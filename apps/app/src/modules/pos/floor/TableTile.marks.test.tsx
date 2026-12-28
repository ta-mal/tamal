import { renderToStaticMarkup } from 'react-dom/server';
import type { Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import type { FloorTable } from '../../../local/queries';
import { FreeTableSheet } from './FreeTableSheet';
import { SeatAsk } from './SeatAsk';
import { TableTile } from './TableTile';

/**
 * #1923 (proposed, "apartar-mesa"): a free table's card says it is held or out of service, has its
 * "⋯" and, by who the person is, its rows; seating a marked table asks first.
 */
const HELD = {
  held: true,
  held_for: '21:00',
  name: 'García',
  changed_at: '2026-12-28T20:00:00Z',
  by: id(44),
};
const OUT = { out_of_service: true, changed_at: '2026-12-28T20:00:00Z', by: id(44) };

const free = (over: Partial<Table> = {}): FloorTable => ({
  table: { id: id(407), area_id: id(400), label: '7', version: 1, seats: 4, ...over },
  orders: [],
});

const tile = (floorTable: FloorTable, withActions = true) =>
  renderToStaticMarkup(
    <TableTile
      floorTable={floorTable}
      now={Date.parse('2026-12-28T20:30:00Z')}
      who={() => null}
      onOpen={() => undefined}
      onActions={withActions ? () => undefined : undefined}
    />,
  );

const sheet = (permissions: { hold: boolean; service: boolean }, floorTable = free()) =>
  renderToStaticMarkup(
    <FreeTableSheet
      floorTable={floorTable}
      canHold={permissions.hold}
      canService={permissions.service}
      timeZone="America/Mexico_City"
      nowMs={Date.parse('2026-12-28T20:40:00Z')}
      onHold={() => undefined}
      onClearHold={() => undefined}
      onService={() => undefined}
      onClose={() => undefined}
    />,
  );

describe("a free table's card", () => {
  it('says "Apartada" and who and when, in its own colour', () => {
    const markup = tile(free({ hold: HELD }));
    expect(markup).toContain('Apartada');
    expect(markup).toContain('21:00 · García');
    expect(markup).toContain('is-held');
  });

  it('says only "Apartada" when the hold has no hour or name', () => {
    const markup = tile(free({ hold: { ...HELD, held_for: null, name: null } }));
    expect(markup).toContain('Apartada');
    expect(markup).not.toContain(' · ');
  });

  it('a hold that was taken off shows nothing', () => {
    const markup = tile(free({ hold: { ...HELD, held: false, held_for: null, name: null } }));
    expect(markup).not.toContain('Apartada');
    expect(markup).toContain('Libre');
  });

  it('is greyed and says "Fuera de servicio", which wins over a hold', () => {
    const markup = tile(free({ hold: HELD, service: OUT }));
    expect(markup).toContain('is-out');
    expect(markup).toContain('Fuera de servicio');
    expect(markup).not.toContain('Apartada');
  });

  it('has the "⋯" when the floor offers actions, and not when it does not', () => {
    expect(tile(free())).toContain('data-testid="table-more"');
    expect(tile(free(), false)).not.toContain('data-testid="table-more"');
  });
});

describe('the rows of a free table\'s "⋯" sheet, by who the person is', () => {
  it('a waiter (sells) can hold but never sees "Fuera de servicio"', () => {
    const markup = sheet({ hold: true, service: false });
    expect(markup).toContain('data-action="hold"');
    expect(markup).toContain('Apartar');
    expect(markup).not.toContain('Fuera de servicio');
    expect(markup).not.toContain('data-action="service"');
  });

  it('a manager (voids too) also sees "Fuera de servicio"', () => {
    const markup = sheet({ hold: true, service: true });
    expect(markup).toContain('data-action="hold"');
    expect(markup).toContain('data-action="service"');
    expect(markup).toContain('Fuera de servicio');
  });

  it('a held table offers "Quitar apartado" in place of "Apartar"', () => {
    const markup = sheet({ hold: true, service: false }, free({ hold: HELD }));
    expect(markup).toContain('Quitar apartado');
    expect(markup).not.toContain('data-action="hold"');
  });

  it('a table out of service offers "Volver a servicio"', () => {
    const markup = sheet({ hold: true, service: true }, free({ service: OUT }));
    expect(markup).toContain('Volver a servicio');
  });

  it("is the actions sheet's own list style", () => {
    const markup = sheet({ hold: true, service: true });
    expect(markup).toContain('pos-actions-list');
    expect(markup).toContain('class="pos-action"');
  });
});

describe('seating a marked table asks first', () => {
  const ask = (floorTable: FloorTable) =>
    renderToStaticMarkup(
      <SeatAsk floorTable={floorTable} onSeat={() => undefined} onClose={() => undefined} />,
    );

  it('names the hour and the name of a hold', () => {
    const markup = ask(free({ hold: HELD }));
    expect(markup).toContain(
      'Mesa 7 está apartada para las 21:00 (García). ¿Sentar aquí de todos modos?',
    );
    expect(markup).toContain('Sentar');
    expect(markup).toContain('Cancelar');
  });

  it('drops what the hold does not have', () => {
    expect(ask(free({ hold: { ...HELD, name: null } }))).toContain(
      'Mesa 7 está apartada para las 21:00. ¿Sentar',
    );
    expect(ask(free({ hold: { ...HELD, held_for: null } }))).toContain(
      'Mesa 7 está apartada (García). ¿Sentar',
    );
    expect(ask(free({ hold: { ...HELD, held_for: null, name: null } }))).toContain(
      'Mesa 7 está apartada. ¿Sentar',
    );
  });

  it('out of service says so', () => {
    expect(ask(free({ service: OUT }))).toContain(
      'Mesa 7 está fuera de servicio. ¿Sentar aquí de todos modos?',
    );
  });
});
