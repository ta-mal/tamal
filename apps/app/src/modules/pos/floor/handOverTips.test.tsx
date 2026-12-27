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

  it('review round 1: a third waiter and an unconfirmed holder are told a manager must confirm', () => {
    expect(R.self).toBe(
      'Las propinas ya cobradas no cambian de dueño. Si la tomas tú, las que se cobren desde ahora serán tuyas; si la pasas a otra persona, un gerente debe confirmarlo.',
    );
    expect(R.manager('Ana')).toBe(
      'Las propinas ya cobradas no cambian de dueño. Un gerente debe confirmar quién atiende esta mesa; mientras, las que se cobren siguen siendo de Ana.',
    );
    expect(R.manager(null)).toContain('siguen siendo de quien la atendía.');
    expect(R.some).toBe(
      'Las propinas ya cobradas no cambian de dueño. Un gerente debe confirmar quién atiende alguna de estas mesas; mientras, sus propinas no cambian de dueño.',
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
      opened_by: ANA,
      assigned_to: ANA,
      events: [],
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
    const sheet = (me: string) =>
      renderToStaticMarkup(
        <PosContext.Provider
          value={{ staffId: me, permissions: ['pos.sell'] } as unknown as PosContextValue}
        >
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
          />
        </PosContext.Provider>,
      );
    expect(sheet(ANA)).toContain(COUNTS);
    // a third waiter (Beto) in Ana's order
    expect(sheet(id(316))).toContain(R.self);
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

  it('review round 1: a hand-over the server will not count says the tips stay', () => {
    expect(D.handed('2', 'Pepe', 'Ana')).toBe(
      'Mesa 2 ahora la atiende Pepe. Un gerente debe confirmarlo; mientras, las propinas siguen siendo de Ana.',
    );
    expect(D.handed('2', 'Pepe', null)).toBe(
      'Mesa 2 ahora la atiende Pepe. Un gerente debe confirmarlo; mientras, las propinas siguen siendo de quien la atendía.',
    );
    expect(D.handedAll(3, 'Pepe', false)).toBe(
      '3 mesas pasaron a Pepe. Un gerente debe confirmar alguna; mientras, sus propinas no cambian de dueño.',
    );
    expect(S.pos.mine.handed('Mesa 2', 'Pepe', 'Ana')).toBe(
      'Mesa 2 pasó a Pepe. Un gerente debe confirmarlo; mientras, las propinas siguen siendo de Ana.',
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
