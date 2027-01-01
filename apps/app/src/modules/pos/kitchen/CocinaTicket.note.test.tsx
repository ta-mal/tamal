import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { KitchenTicketView } from '../../../local/kitchenDocs';
import { TableNoteSheet } from '../order/TableNoteSheet';
import { CocinaTicket } from './CocinaTicket';
import { StationChip } from './StationChip';

/** TM-2156 (proposed, recommended default (waiter loop r132)): "Nota nueva" on a late note. */
const ticket = {
  key: 'o1:e1',
  orderId: 'o1',
  order: { channel: 'dine_in', table_label: '6', name: null, note: 'Prisa' },
  stationId: 's1',
  sentAt: '2026-12-29T18:00:00.000Z',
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
  noteNewAt: '2026-12-29T18:10:00.000Z',
} as unknown as KitchenTicketView;

const html = (noteNew: boolean) =>
  renderToStaticMarkup(
    <CocinaTicket
      ticket={ticket}
      title="Mesa 6"
      minutes={3}
      pickup={null}
      pace="ok"
      doneOf={() => false}
      busyOf={() => false}
      nameOf={() => 'Chuy'}
      canVouch={false}
      checking={false}
      others={[]}
      moving={null}
      onMoveAsk={() => undefined}
      onMove={() => undefined}
      onMoveCancel={() => undefined}
      noteNew={noteNew}
      onNoteSeen={() => undefined}
      onDish={() => undefined}
      onReady={() => undefined}
      onCheck={() => undefined}
      onVouch={() => undefined}
    />,
  );

describe('the Cocina ticket with a new table note (TM-2156)', () => {
  it('tags the note "Nota nueva" and makes it a button to tap', () => {
    const markup = html(true);
    expect(markup).toContain('data-testid="cocina-note-new"');
    expect(markup).toContain('Nota nueva');
    expect(markup).toMatch(/<button[^>]*data-testid="cocina-table-note"/u);
    expect(markup).toContain('Nota de mesa: Prisa');
  });

  it('shows the note as before, with no tag, once it was seen', () => {
    const markup = html(false);
    expect(markup).not.toContain('Nota nueva');
    expect(markup).toMatch(/<p[^>]*data-testid="cocina-table-note"/u);
    expect(markup).toContain('Nota de mesa: Prisa');
  });
});

describe('the station chip (TM-2156)', () => {
  const chip = (freshNote: boolean) =>
    renderToStaticMarkup(
      <StationChip name="Barra" pressed={false} freshNote={freshNote} onPick={() => undefined} />,
    );

  it('shows a dot while a ticket there has an unseen new note', () => {
    expect(chip(true)).toContain('data-testid="cocina-station-dot"');
    expect(chip(true)).toContain('aria-label="Barra: hay una nota nueva"');
  });

  it('shows no dot otherwise', () => {
    expect(chip(false)).not.toContain('cocina-station-dot');
  });
});

describe('the note sheet once the order was sent (TM-2156)', () => {
  const sheet = (sent: boolean) =>
    renderToStaticMarkup(
      <TableNoteSheet note={null} sent={sent} onSave={() => undefined} onClose={() => undefined} />,
    );

  it('stops promising the printed comanda and says the kitchen sees it marked as new', () => {
    const markup = sheet(true);
    expect(markup).toContain('La cocina la verá marcada como nueva en su pantalla.');
    expect(markup).not.toContain('la cocina en la comanda');
  });

  it('keeps the first wording before Enviar', () => {
    expect(sheet(false)).toContain('La ven los meseros en Mesas y la cocina en la comanda.');
  });
});
