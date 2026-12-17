import { ApiError, type CheckPayLink, centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { type PayLinkCall, requestPayLink } from './payLink';

const URL = 'https://tamal.app/p#q2sVb0mEYp9xK3TzA1cHfQ';
const LINK: CheckPayLink = {
  order_id: 'o',
  check_id: 'c',
  url: URL,
  amount: centavos(58000),
  created_at: '2026-12-17T14:00:00Z',
  expires_at: '2026-12-17T17:00:00Z',
};
const refused = (status: number) =>
  new ApiError({
    operation: 'createCheckPayLink',
    code: status === 409 ? 'nothing_due' : 'not_found',
    status,
    message: 'refused',
    messageEs: 'No.',
  });

describe('asking the server for a check’s pay link (#905)', () => {
  it('names the order and the check, and sends no amount', async () => {
    const seen: unknown[] = [];
    const call: PayLinkCall = (name, args) => {
      seen.push(name, args);
      return Promise.resolve(LINK);
    };
    expect(await requestPayLink(call, 'order-1', 'check-1')).toEqual({ kind: 'link', url: URL });
    expect(seen).toEqual([
      'createCheckPayLink',
      { path: { orderId: 'order-1', checkId: 'check-1' } },
    ]);
  });

  it('prints no QR and no excuse when the server says nothing can be paid', async () => {
    const call: PayLinkCall = () => Promise.reject(refused(409));
    expect(await requestPayLink(call, 'o', 'c')).toEqual({ kind: 'none' });
  });

  it('is unavailable offline, on a server error, on an unknown order and on a link of another page', async () => {
    for (const reason of [new TypeError('Failed to fetch'), refused(503), refused(404)]) {
      const call: PayLinkCall = () => Promise.reject(reason);
      expect(await requestPayLink(call, 'o', 'c')).toEqual({ kind: 'unavailable' });
    }
    for (const url of [
      'https://evil.example/p#x',
      'https://tamal.app/p#short',
      'https://tamal.app/p#q2sVb0mEYp9xK3TzA1cHfQ é',
    ]) {
      const odd: PayLinkCall = () => Promise.resolve({ ...LINK, url });
      expect(await requestPayLink(odd, 'o', 'c')).toEqual({ kind: 'unavailable' });
    }
  });

  it('gives up after the wait, so a dead network never holds the printer', async () => {
    const never: PayLinkCall = () => new Promise(() => undefined);
    const started = Date.now();
    expect(await requestPayLink(never, 'o', 'c', 30)).toEqual({ kind: 'unavailable' });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
