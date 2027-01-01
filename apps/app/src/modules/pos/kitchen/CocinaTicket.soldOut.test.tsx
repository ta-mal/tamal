import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { KitchenLineView, KitchenTicketView } from '../../../local/kitchenDocs';
import { CocinaTicket, toldText } from './CocinaTicket';

/**
 * #1903 (proposed, recommended default "avisar-meseros", waiter loop r68): on Cocina a dish sent
 * and not done whose dish ran out reads "AGOTADO" with "Avisar al mesero"; a done one does not.
 */
const lineView = (id: string, name: string, extra: Partial<KitchenLineView>): KitchenLineView => ({
  id,
  qty: '4',
  name,
  modifiers: [],
  note: null,
  allergy: null,
  seat: null,
  voided: false,
  soldOut: false,
  replaced: false,
  done: false,
  doneBy: [],
  plates: 4,
  movable: true,
  change: null,
  ...extra,
});

const ticket = (lines: KitchenLineView[]): KitchenTicketView => ({
  key: 'o1:s1',
  orderId: 'o1',
  order: { channel: 'dine_in', table_label: '3', name: null, assigned_to: 'ana', folio: 'A-0001' },
  stationId: 'k',
  sentAt: '2026-12-28T12:00:00Z',
  lineIds: lines.map((l) => l.id),
  lines,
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

const html = (view: KitchenTicketView) =>
  renderToStaticMarkup(
    <CocinaTicket
      ticket={view}
      title="Mesa 3"
      minutes={9}
      pickup={null}
      pace="ok"
      doneOf={(l) => l.done}
      busyOf={() => false}
      nameOf={(staffId) => (staffId === 'ana' ? 'Ana' : 'Alguien')}
      canVouch={false}
      checking={false}
      others={[{ id: 'b', name: 'Barra' }]}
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

describe('Cocina: a sent dish that ran out (#1903)', () => {
  it('reads AGOTADO with "Avisar al mesero" on that dish only', () => {
    const markup = html(
      ticket([
        lineView('a', 'Pozole', { soldOut: true }),
        lineView('b', 'Coronas', { qty: '3', plates: 3 }),
      ]),
    );
    expect(markup.match(/data-testid="cocina-sold-out"/g)).toHaveLength(1);
    expect(markup).toContain('>AGOTADO<');
    expect(markup.match(/data-testid="cocina-tell"/g)).toHaveLength(1);
    expect(markup).toContain('Avisar al mesero');
    expect(markup).toContain('aria-label="Avisar al mesero: 4 Pozole, Mesa 3"');
  });

  it('shows nothing for a dish that is not marked', () => {
    const markup = html(ticket([lineView('a', 'Pozole', {})]));
    expect(markup).not.toContain('cocina-sold-out');
    expect(markup).not.toContain('cocina-tell');
  });

  it('says whose table it is and that the waiter already sees it', () => {
    expect(toldText('Ana', 'Mesa 3', 'Pozole')).toBe(
      'Ana ya ve “Agotado: Pozole” en Mesa 3, en su tablet.',
    );
    expect(toldText(null, 'Para llevar', 'Pozole')).toBe(
      'Las tablets ya muestran “Agotado: Pozole” en Para llevar.',
    );
  });
});
