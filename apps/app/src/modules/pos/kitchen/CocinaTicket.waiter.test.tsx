import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { KitchenTicketView } from '../../../local/kitchenDocs';
import type { ReadyTicketView } from '../../../local/kitchenListas';
import { CocinaTicket } from './CocinaTicket';
import { K, stationWord } from './kitchenStrings';
import { ListasPanel } from './ListasPanel';

/**
 * TM-2350 (proposed, recommended default, blind loop r179): every station card names the waiter
 * by first name next to the table ("Mesa 2 · Ana"); the recall is worded by the station's own
 * name ("Volver a barra"), never a fixed "cocina".
 */
const ticket = (assignedTo: string): KitchenTicketView => ({
  key: 'o1:b',
  orderId: 'o1',
  order: {
    channel: 'dine_in',
    table_label: '2',
    name: null,
    assigned_to: assignedTo,
    folio: 'A-0001',
  },
  stationId: 'b',
  sentAt: '2026-12-28T12:00:00Z',
  lineIds: [],
  lines: [],
  addition: false,
  allergyLineIds: [],
  allergyChecked: false,
  tableAllergyIds: [],
  doubtful: [],
  remakeIds: [],
  remake: null,
  pickupMs: null,
  movedFrom: null,
  noteNewAt: null,
});

const html = (view: KitchenTicketView, nameOf: (id: string) => string) =>
  renderToStaticMarkup(
    <CocinaTicket
      ticket={view}
      title="Mesa 2"
      minutes={1}
      pickup={null}
      pace="ok"
      doneOf={(l) => l.done}
      busyOf={() => false}
      nameOf={nameOf}
      canVouch={false}
      checking={false}
      others={[]}
      moving={null}
      onMoveAsk={() => undefined}
      onMove={() => undefined}
      onMoveCancel={() => undefined}
      noteNew={false}
      onNoteSeen={() => undefined}
      onDish={() => undefined}
      onReady={() => undefined}
      onCheck={() => undefined}
      onVouch={() => undefined}
    />,
  );

describe('a station card names the waiter (TM-2350)', () => {
  it('shows the first name after the table, inside the header', () => {
    const markup = html(ticket('ana'), () => 'Ana García');
    expect(markup).toContain('data-testid="cocina-waiter"');
    expect(markup).toContain('· Ana<');
    expect(markup).not.toContain('García');
    expect(markup.indexOf('Mesa 2')).toBeLessThan(markup.indexOf('· Ana'));
  });

  it('shows nothing for an order nobody is assigned to (QR or app)', () => {
    expect(html(ticket(''), () => 'Ana')).not.toContain('cocina-waiter');
  });

  it('shows nothing for a person this tablet does not know', () => {
    expect(html(ticket('zz'), () => K.someone)).not.toContain('cocina-waiter');
  });
});

const ready: ReadyTicketView = {
  key: 'o1:b',
  orderId: 'o1',
  order: { channel: 'dine_in', table_label: '2', name: null, folio: 'A-0001' },
  stationId: 'b',
  sentAt: '2026-12-28T12:00:00Z',
  readyAt: '2026-12-28T12:05:00Z',
  eventIds: ['e1'],
  lines: [],
  remake: false,
  replaced: false,
  voided: false,
};

const listas = (stationName: string) =>
  renderToStaticMarkup(
    <ListasPanel
      rows={[ready]}
      now={Date.parse('2026-12-28T12:06:00Z')}
      stationName={stationName}
      recalling={new Set()}
      onRecall={() => undefined}
      onRecallDish={() => undefined}
      onClose={() => undefined}
    />,
  );

describe('the recall is worded by the station (TM-2350)', () => {
  it('says "Volver a barra" on Barra and "Volver a cocina" on Cocina', () => {
    const bar = listas('Barra');
    expect(bar).toContain('>Volver a barra<');
    expect(bar).toContain('aria-label="Volver a barra: Mesa 2"');
    expect(bar).not.toContain('Volver a cocina');
    expect(listas('Cocina')).toContain('>Volver a cocina<');
  });

  it('words the notices and errors by the station name from data', () => {
    expect(K.recalled('Mesa 2', 'Barra')).toBe('Mesa 2: vuelve a barra.');
    expect(K.dishRecalled('2 Corona', 'Mesa 2', 'Barra')).toBe('Mesa 2: 2 Corona vuelve a barra.');
    expect(K.recallFailed('Barra')).toBe('No se pudo volver a barra. Intenta otra vez.');
    expect(K.undoFailed('Barra')).toBe(
      'No se pudo deshacer. Búscala en Listas y toca Volver a barra.',
    );
    expect(stationWord('  Parrilla ')).toBe('parrilla');
    expect(stationWord('')).toBe('cocina');
  });
});
