import { describe, expect, it } from 'vitest';
import { listOrderIds, type OrderReader } from '../e2e/server-orders';

/** A server like the mock: `limit` at most 200, `next_cursor` is the offset of the next page. */
function serverWith(total: number): OrderReader & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    get(url) {
      calls.push(url);
      const params = new URL(url, 'http://mock').searchParams;
      const limit = Math.min(Number(params.get('limit') ?? 50), 200);
      const start = Number(params.get('cursor') ?? 0);
      const end = Math.min(start + limit, total);
      const items = Array.from({ length: end - start }, (_, i) => ({ id: `order-${start + i}` }));
      const next_cursor = end < total ? String(end) : null;
      return Promise.resolve({ json: () => Promise.resolve({ items, next_cursor }) });
    },
  };
}

describe('listOrderIds (#787)', () => {
  it('reads past the first 200 orders of a long-lived mock', async () => {
    const server = serverWith(450);
    const ids = await listOrderIds(server, {}, 'status=open');
    expect(ids).toHaveLength(450);
    expect(ids.at(-1)).toBe('order-449');
    expect(server.calls).toHaveLength(3);
  });

  it('makes one call when everything fits on one page', async () => {
    const server = serverWith(7);
    expect(await listOrderIds(server, {}, 'status=closed')).toHaveLength(7);
    expect(server.calls).toEqual(['/v1/orders?status=closed&limit=200']);
  });
});
