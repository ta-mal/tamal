import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Order } from '@tamal/api-client';
import { id } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import type { Authority } from '../../../pin/authority';
import { S } from '../../../strings';
import { HandedAwayList } from '../mine/HandedAwayList';
import { PosContext, type PosContextValue } from '../PosContext';
import { TransferSheet } from '../order/TransferSheet';
import { HandOverNames } from './HandOverNames';
import { handedToast } from './tipRuleText';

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

const BETO = id(316);
const CARLA = id(317);

/** Ana's Mesa 2, opened by her. */
const order = (): Order =>
  ({
    id: id(902),
    folio: 'A-0002',
    status: 'open',
    channel: 'dine_in',
    table_id: id(502),
    table_label: '2',
    opened_by: ANA,
    assigned_to: ANA,
    events: [],
    lines: [],
    payments: [],
    checks: [],
    totals: { total: 13000, due: 13000, paid: 0 },
  }) as unknown as Order;

/** The same table, handed by Carla (neither end, no manager) to Beto: the server marked it. */
const markedToBeto = (): Order =>
  ({
    ...order(),
    assigned_to: BETO,
    events: [
      {
        id: id(990),
        kind: 'waiter_changed',
        at: '2026-12-27T20:30:00.000Z',
        by: CARLA,
        data: { from: ANA, to: BETO },
        unproven: true,
      },
    ],
  }) as unknown as Order;

const R = S.pos.floor.actions.tipRule;
const COUNTS =
  'Las propinas ya cobradas no cambian de dueño; las que se cobren desde ahora serán de quien elijas.';

describe('the hand-over sheets say whose the tips are before the tap (#1806)', () => {
  it('what was paid keeps its owner, the rest is the next one’s', () => {
    const markup = names(R.counts);
    expect(R.counts).toBe(COUNTS);
    expect(markup).toContain(COUNTS);
    expect(markup).toContain('data-testid="tip-rule"');
    expect(markup).toContain('>Pepe</button>');
  });

  it('review rounds 1-2: a third waiter and an unconfirmed holder are told what works today', () => {
    expect(R.self).toBe(
      'Si la tomas tú, las propinas nuevas serán tuyas. Para dársela a otra persona, que la pase quien la atiende o un gerente.',
    );
    expect(R.manager('Ana')).toBe(
      'Las propinas siguen siendo de Ana. Para cambiarlas, primero regresa la mesa a Ana.',
    );
    expect(R.manager(null)).toBe(
      'Las propinas siguen siendo de quien la atendía. Para cambiarlas, primero regresa la mesa a esa persona.',
    );
    expect(R.some).toBe(
      'Las propinas ya cobradas no cambian de dueño. Las de alguna de estas mesas seguirán siendo de quien la atendía hasta que se la regreses.',
    );
  });

  it('the order’s "Cambiar mesero" says it too', () => {
    const floor: Floor = {
      areas: [],
      elsewhere: [],
      names: { [ANA]: 'Ana', [PEPE]: 'Pepe' },
      waiters: [{ id: ANA, name: 'Ana' }, ...people],
    };
    const sheet = (me: string, of = order()) =>
      renderToStaticMarkup(
        <PosContext.Provider
          value={{ staffId: me, permissions: ['pos.sell'] } as unknown as PosContextValue}
        >
          <TransferSheet
            order={of}
            floor={floor}
            authority={{} as Authority}
            canVoid={false}
            canDiscount={false}
            initialMode="waiter"
            onMove={() => Promise.resolve()}
            onWaiter={() => Promise.resolve()}
            onMerge={() => Promise.resolve()}
            onClose={() => undefined}
          />
        </PosContext.Provider>,
      );
    expect(sheet(ANA)).toContain(COUNTS);
    // a third waiter (Beto) in Ana's order
    expect(sheet(BETO)).toContain(R.self);
    // Beto holds it on the floor by a hand-over the server marked: the tips stay with Ana
    expect(sheet(BETO, markedToBeto())).toContain(R.manager('Ana'));
  });
});

describe('every hand-over toast says whose the tips are from now on (#1806)', () => {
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

  it('review rounds 1-2: a hand-over the server will not count says the tips stay', () => {
    expect(D.handed('2', 'Pepe', 'Ana')).toBe(
      'Mesa 2 ahora la atiende Pepe. Sus propinas siguen siendo de Ana.',
    );
    expect(D.handed('2', 'Pepe', null)).toBe(
      'Mesa 2 ahora la atiende Pepe. Sus propinas siguen siendo de quien la atendía.',
    );
    expect(D.handedAll(3, 'Pepe', false)).toBe(
      '3 mesas pasaron a Pepe. Las propinas de alguna siguen siendo de quien la atendía.',
    );
    expect(D.handedAll(1, 'Pepe', false)).toBe(
      '1 mesa pasó a Pepe. Sus propinas siguen siendo de quien la atendía.',
    );
    expect(S.pos.mine.handed('Mesa 2', 'Pepe', 'Ana')).toBe(
      'Mesa 2 pasó a Pepe. Sus propinas siguen siendo de Ana.',
    );
  });

  it('review round 2: Mesas’ toast reads the order as it is before the change', () => {
    const viewer = (me: string) => ({
      permissions: ['pos.sell'] as const,
      me,
      who: (staffId: string) => ({ [ANA]: 'Ana', [PEPE]: 'Pepe' })[staffId] ?? null,
    });
    const move = { to: PEPE, name: 'Pepe', label: '2' };
    expect(handedToast(order(), viewer(ANA), move)).toBe(
      'Mesa 2 ahora la atiende Pepe. Las propinas que se cobren desde ahora serán de Pepe.',
    );
    // a third waiter (Beto): the server marks it, the tips stay with Ana
    expect(handedToast(order(), viewer(BETO), move)).toBe(
      'Mesa 2 ahora la atiende Pepe. Sus propinas siguen siendo de Ana.',
    );
    // Ana's table reached Beto by a hand-over the server marked: Beto handing it on moves nothing
    expect(handedToast(markedToBeto(), viewer(BETO), move)).toBe(
      'Mesa 2 ahora la atiende Pepe. Sus propinas siguen siendo de Ana.',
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
      'Las propinas cobradas mientras atendías estas mesas siguen siendo tuyas; las de después son de quien las atiende.',
    );
  });

  it('shows nothing when she handed nothing on', () => {
    expect(renderToStaticMarkup(<HandedAwayList rows={[]} />)).toBe('');
  });
});
