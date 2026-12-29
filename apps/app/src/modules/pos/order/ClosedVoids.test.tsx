import type { Order, OrderLine } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { ClosedVoidsList } from './ClosedVoids';

/**
 * #1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90): a paid bill keeps
 * the dish taken off after it was sent, struck through under "Anulados", with who took it off,
 * who allowed it, when and why; a dish taken off before it was sent is no void and is not there.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-29T01:00:00Z'); // 19:00 in Mexico City
const ZONE = 'America/Mexico_City';
const ANA = id(300);
const MARISOL = id(301);
const ana = (offset = 0): Actor => ({ by: ANA, deviceId: id(900), now: T + offset });
const NAMES = { [ANA]: 'Ana', [MARISOL]: 'Marisol' };
const REASONS = { error_captura: 'Se capturó mal' };

function paidMesa2(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(402), label: 'Mesa 2' } },
    ana(),
  );
  const three = addLine(
    addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: PASTOR }, ana(2)),
    { item: PASTOR },
    ana(3),
  );
  const [kept, voided, unsent] = three.lines ?? [];
  if (kept === undefined || voided === undefined || unsent === undefined) throw new Error('lines');
  const sent = new Date(T + 60_000).toISOString();
  const gone = {
    at: new Date(T + 120_000).toISOString(),
    by: ANA,
    reason_code: 'error_captura',
    was_prepared: false,
  };
  return computeOrder({
    ...three,
    status: 'closed',
    lines: [
      { ...kept, sent_at: sent },
      { ...voided, sent_at: sent, void: { ...gone, authorized_by: MARISOL } },
      { ...unsent, void: gone },
    ],
  });
}

const AGUACATE = {
  group_id: id(810),
  option_id: id(811),
  name: 'Aguacate',
  price_delta: 2000,
} as unknown as NonNullable<OrderLine['modifiers']>[number];

/**
 * #1831 with #1970: a paid bill where "Cambiar extras" took the avocado (+$20) off a sent taco
 * (`lower`) or put it on (`!lower`): the old line voided with `cambio_extras`, a manager's PIN for
 * the lower price, and its new line made by the same person at the void's instant.
 */
function changedPaid(lower: boolean): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0002', table: { id: id(403), label: 'Mesa 3' } },
    ana(),
  );
  const two = addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: PASTOR }, ana(2));
  const [old, now] = two.lines ?? [];
  if (old === undefined || now === undefined) throw new Error('lines');
  const sent = new Date(T + 60_000).toISOString();
  const at = new Date(T + 120_000).toISOString();
  return computeOrder({
    ...two,
    status: 'closed',
    lines: [
      {
        ...old,
        sent_at: sent,
        modifiers: lower ? [AGUACATE] : [],
        void: {
          at,
          by: ANA,
          reason_code: 'cambio_extras',
          note: lower ? 'sin aguacate' : 'con aguacate',
          was_prepared: false,
          ...(lower ? { authorized_by: MARISOL } : {}),
        },
      },
      {
        ...now,
        created_at: at,
        created_by: ANA,
        sent_at: sent,
        modifiers: lower ? [] : [AGUACATE],
      },
    ],
  });
}

const markup = (order: Order) =>
  renderToStaticMarkup(
    <ClosedVoidsList order={order} names={NAMES} reasons={REASONS} timeZone={ZONE} />,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('the voided dishes on a closed bill (#1970)', () => {
  it('lists the sent dish taken off, struck through, with who, who allowed it, when and why', () => {
    const html = markup(paidMesa2());
    expect(html).toContain('data-testid="closed-voids"');
    expect(html.match(/data-void-line/g)).toHaveLength(1);
    expect(html).toMatch(/<s>1 [^<]*<\/s>/);
    const words = text(html);
    expect(words).toContain('Anulados');
    expect(words).toContain('19:02 · Anuló Ana · Autorizó Marisol');
    expect(words).toContain('Se capturó mal · No se preparó');
    expect(words).toMatch(/\$\d+\.\d{2}/);
  });

  it('lists a change of extras that lowered the price as the corte does: the drop, whole', () => {
    const html = markup(changedPaid(true));
    expect(html.match(/data-void-line/g)).toHaveLength(1);
    expect(html).toMatch(/<s>1 Taco al pastor<\/s>/);
    const words = text(html);
    expect(words).toContain('19:02 · Anuló Ana · Autorizó Marisol');
    expect(words).toContain('Cambió extras · No se preparó');
    expect(words).toContain('Nota: sin aguacate');
    expect(words).toContain('$20.00');
  });

  it('shows nothing for a change of extras that raised the price: no void at all', () => {
    expect(markup(changedPaid(false))).toBe('');
  });

  it('shows nothing on a bill with no void', () => {
    const order = paidMesa2();
    const clean = { ...order, lines: (order.lines ?? []).filter((l) => l.void == null) };
    expect(markup(clean)).toBe('');
  });
});
