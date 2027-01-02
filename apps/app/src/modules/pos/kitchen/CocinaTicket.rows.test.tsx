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
    change: null,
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
    noteNewAt: null,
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
        noteNew={false}
        onNoteSeen={() => undefined}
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

  // #2004: the same dish across seats is one row "3 × Pastor", its seats as buttons under it.
  it('shows one row with a count and a button per seat, each with its own state', () => {
    const lines = [
      line('a', { seat: 3, done: true }),
      line('b', { seat: 1 }),
      line('c', { seat: 2 }),
    ];
    const html = render(lines, (l) => l.done, no);
    expect(count(html, 'data-testid="cocina-line"')).toBe(1);
    expect(html).toContain('<b>3</b> × Pastor');
    expect(count(html, 'data-testid="cocina-seat"')).toBe(3);
    expect(html).toContain('aria-label="Hecho: Asiento 1, 1 Pastor, Mesa 3"');
    expect(html).toContain('aria-label="Deshacer: Asiento 3, 1 Pastor, Mesa 3"');
    expect(html).not.toContain('class="cocina-seat"');
  });

  it('disables every seat button while any plate of the row saves', () => {
    const lines = [line('a', { seat: 1 }), line('b', { seat: 2 }), line('c', { seat: 3 })];
    const saving = (l: KitchenLineView) => l.id === 'b';
    const html = render(lines, no, saving);
    const buttons = html.match(/<button[^>]*data-testid="cocina-seat"[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button).toContain('disabled=""');
  });

  it('keeps a single seat as text, with no seat buttons', () => {
    const html = render([line('a', { seat: 4 }), line('b', { seat: 4 })], no, no);
    expect(count(html, 'data-testid="cocina-seat"')).toBe(0);
    expect(html).toContain('Asiento 4');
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

  // TM-2335: the visible button, only while the dish can move.
  it('shows a visible "Pasar a…" button on a dish that can move, named with the dish', () => {
    const html = render([line('a')], no, no);
    expect(count(html, 'data-testid="cocina-pass"')).toBe(1);
    expect(html).toContain('aria-label="Pasar a…: 1 Pastor"');
    expect(html).toContain('data-passable="true"');
  });

  it('shows no "Pasar a…" button on a done dish, a combo or a cancelled dish', () => {
    expect(render([line('a')], () => true, no)).not.toContain('cocina-pass');
    expect(render([line('a', { movable: false })], no, no)).not.toContain('cocina-pass');
    expect(render([line('a', { voided: true })], no, no)).not.toContain('cocina-pass');
  });
});
