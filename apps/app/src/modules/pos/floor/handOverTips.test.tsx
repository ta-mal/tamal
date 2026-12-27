import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Order } from '@tamal/api-client';
import { id } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import type { Authority } from '../../../pin/authority';
import { S } from '../../../strings';
import { HandedAwayList } from '../mine/HandedAwayList';
import { TransferSheet } from '../order/TransferSheet';
import { HandOverNames } from './HandOverNames';

/**
 * #1806 "propina-quien-cobra" (waiter loop r45): a tip is whoever holds the table when the guest
 * pays. Every hand-over sheet says so before the tap, every toast after it names who gets the
 * tips from now on, and the earlier waiter's Mi turno lists the tables with "propina: Pepe".
 */
const ANA = id(315);
const PEPE = id(318);
const people = [
  { id: PEPE, name: 'Pepe' },
  { id: id(316), name: 'Beto' },
];

const names = (tipRule: string) =>
  renderToStaticMarkup(
    <HandOverNames
      title="Mesas de Ana"
      subtitle="Mesa 2, Mesa 3 y Mesa 4. Toca el nombre de quien las atiende."
      tipRule={tipRule}
      label="Pasar todas sus mesas a…"
      people={people}
      disabled={false}
      error={null}
      onPick={() => undefined}
      onClose={() => undefined}
    />,
  );

describe('the hand-over sheets say whose the tips are before the tap (#1806)', () => {
  it('names the waiter handing over: what was paid stays hers, the rest is the next one’s', () => {
    const markup = names(S.pos.floor.actions.tipRule('Ana'));
    expect(markup).toContain(
      'Las propinas ya cobradas siguen siendo de Ana; las que se cobren desde ahora serán de quien elijas.',
    );
    expect(markup).toContain('data-testid="tip-rule"');
    expect(markup).toContain('>Pepe</button>');
  });

  it('says "tuyas" to the waiter handing her own, and stays generic with no name', () => {
    expect(S.pos.floor.actions.tipRule('Ana', true)).toBe(
      'Las propinas ya cobradas siguen siendo tuyas; las que se cobren desde ahora serán de quien elijas.',
    );
    expect(S.pos.floor.actions.tipRule(null)).toBe(
      'Las propinas que se cobren desde ahora serán de quien elijas.',
    );
  });

  it('the order’s "Cambiar mesero" says it too', () => {
    const order = {
      id: id(902),
      folio: 'A-0002',
      status: 'open',
      channel: 'dine_in',
      table_id: id(502),
      table_label: '2',
      assigned_to: ANA,
      lines: [],
      payments: [],
      checks: [],
      totals: { total: 13000, due: 13000, paid: 0 },
    } as unknown as Order;
    const floor: Floor = {
      areas: [],
      elsewhere: [],
      names: { [ANA]: 'Ana', [PEPE]: 'Pepe' },
      waiters: [{ id: ANA, name: 'Ana' }, ...people],
    };
    const markup = renderToStaticMarkup(
      <TransferSheet
        order={order}
        floor={floor}
        authority={{} as Authority}
        canVoid={false}
        canDiscount={false}
        initialMode="waiter"
        onMove={() => Promise.resolve()}
        onWaiter={() => Promise.resolve()}
        onMerge={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain(
      'Las propinas ya cobradas siguen siendo de Ana; las que se cobren desde ahora serán de quien elijas.',
    );
  });
});

describe('every hand-over toast names who gets the tips from now on (#1806)', () => {
  const D = S.pos.floor.done;
  it('one table, all of them, and Mi turno’s', () => {
    expect(D.handed('2', 'Pepe')).toBe(
      'Mesa 2 ahora la atiende Pepe. Las propinas que se cobren desde ahora serán de Pepe.',
    );
    expect(D.handedAll(3, 'Pepe')).toBe(
      '3 mesas pasaron a Pepe. Las propinas que se cobren desde ahora serán de Pepe.',
    );
    expect(D.handedAll(1, 'Pepe')).toBe(
      '1 mesa pasó a Pepe. Las propinas que se cobren desde ahora serán de Pepe.',
    );
    expect(S.pos.mine.handed('Mesa 2', 'Pepe')).toBe(
      'Mesa 2 pasó a Pepe. Las propinas que se cobren desde ahora serán de Pepe.',
    );
  });
});

describe('the earlier waiter’s Mi turno lists the tables she handed on (#1806)', () => {
  it('each with "propina: Pepe", and the rule in one line', () => {
    const markup = renderToStaticMarkup(
      <HandedAwayList
        rows={[
          {
            orderId: id(902),
            tableLabel: '2',
            name: null,
            channel: 'dine_in',
            to: 'Pepe',
          },
          { orderId: id(903), tableLabel: '3', name: null, channel: 'dine_in', to: null },
        ]}
      />,
    );
    expect(markup).toContain('Mesas que ya no atiendes');
    expect(markup).toContain('Mesa 2 · propina: Pepe');
    expect(markup).toContain('Mesa 3 · propina: otra persona');
    expect(markup).toContain(
      'Las propinas que se cobraron antes de pasarlas siguen siendo tuyas; las de después son de quien la atiende.',
    );
  });

  it('shows nothing when she handed nothing on', () => {
    expect(renderToStaticMarkup(<HandedAwayList rows={[]} />)).toBe('');
  });
});
