import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { KitchenLineView, KitchenTicketView } from '../../../local/kitchenDocs';
import { CocinaTicket } from './CocinaTicket';

/**
 * #1924 (proposed, recommended default "comanda-grande"): two lines of the same dish are one row
 * "2 Pastor" and stay one row (disabled, busy) while one of them is still saving, so a second tap
 * cannot write the other plate twice.
 */
function line(id: string, patch: Partial<KitchenLineView> = {}): KitchenLineView {
  return {
    id,
    qty: '1',
    name: 'Pastor',
    modifiers: [],
    note: null,
    allergy: null,
    seat: null,
    voided: false,
    soldOut: false,
    replaced: false,
    done: false,
    doneBy: [],
    plates: 1,
    movable: true,
    ...patch,
  };
}

function ticketOf(lines: KitchenLineView[]): KitchenTicketView {
  return {
    key: 'k',
    orderId: 'o',
    order: {
      channel: 'dine_in',
      table_label: '3',
      name: null,
      assigned_to: 'ana',
      folio: 'A-0001',
    },
    stationId: 's',
    sentAt: '2026-12-28T18:00:00Z',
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
  };
}

function render(
  lines: KitchenLineView[],
  doneOf: (l: KitchenLineView) => boolean,
  busyOf: (l: KitchenLineView) => boolean,
  moving: string | null = null,
): string {
  return renderToStaticMarkup(
    <ol>
      <CocinaTicket
        ticket={ticketOf(lines)}
        title="Mesa 3"
        minutes={4}
        pickup={null}
        pace="ok"
        doneOf={doneOf}
        busyOf={busyOf}
        nameOf={() => 'Beto'}
        canVouch={false}
        checking={false}
        others={[{ id: 'b', name: 'Barra' }]}
        moving={moving}
        onMoveAsk={() => undefined}
        onMove={() => undefined}
        onMoveCancel={() => undefined}
        onDish={() => undefined}
        onReady={() => undefined}
        onCheck={() => undefined}
        onVouch={() => undefined}
      />
    </ol>,
  );
}

const no = () => false;
const count = (html: string, part: string) => html.split(part).length - 1;

describe('CocinaTicket rows (#1924)', () => {
  it('shows the same dish once, with its count', () => {
    const html = render([line('a'), line('b')], no, no);
    expect(count(html, 'data-testid="cocina-line"')).toBe(1);
    expect(html).toContain('Hecho: 2 Pastor, Mesa 3');
  });

  it('keeps the row together and busy while one plate saves', () => {
    const saving = (l: KitchenLineView) => l.id === 'a';
    const html = render([line('a'), line('b')], saving, saving);
    expect(count(html, 'data-testid="cocina-line"')).toBe(1);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('disabled');
    // Only one plate is done, so the row is not shown done.
    expect(html).toContain('data-done="false"');
  });

  it('marks a ticket of more than 4 rows as big', () => {
    const lines = ['a', 'b', 'c', 'd', 'e'].map((id) => line(id, { name: `Plato ${id}` }));
    expect(render(lines, no, no)).toContain('data-big="true"');
    expect(render(lines.slice(0, 4), no, no)).toContain('data-big="false"');
  });
});

describe('"Pasar a…" on a grouped row (#1811 with #1924)', () => {
  it('names and moves one plate of "2 Pastor": the row\'s first line', () => {
    const html = render([line('a'), line('b')], no, no, 'a');
    expect(html).toContain('Hecho: 2 Pastor, Mesa 3');
    expect(html).toContain('aria-label="Pasar a otra estación: 1 Pastor"');
    expect(html).toContain('aria-label="Pasar 1 Pastor a Barra"');
    expect(html).not.toContain('Pasar 2 Pastor');
  });
});
