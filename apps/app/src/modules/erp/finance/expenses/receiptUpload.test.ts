import { describe, expect, it } from 'vitest';
import { type PhotoState, ReceiptUpload } from './receiptUpload';

const blob = (text: string) => new Blob([text]);

/** An API whose uploads end when the test says so, in any order. */
function slowApi() {
  const sent: { file: Blob; finish: (id: string) => void; fail: () => void }[] = [];
  const api = {
    call: (_name: string, args: { body: { file: Blob } }) =>
      new Promise<{ id: string }>((resolve, reject) => {
        sent.push({
          file: args.body.file,
          finish: (id) => {
            resolve({ id });
          },
          fail: () => {
            reject(new Error('down'));
          },
        });
      }),
  };
  return { api: api as never, sent };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const previews = { make: (b: Blob) => `blob:${String(b.size)}`, revoke: () => undefined };
/** shrinking is asked for A and B; each answers its own bytes with a mark */
const shrink = (file: Blob) => Promise.resolve(new Blob([`small-of-${String(file.size)}`]));

describe('picking a photo while another is still going up', () => {
  it('lets the first one go stale: its answer changes nothing', async () => {
    const { api, sent } = slowApi();
    const states: PhotoState[] = [];
    const up = new ReceiptUpload(api, (s) => states.push(s), shrink, previews);
    up.pick(blob('AAAA')); // A: 4 bytes
    await tick();
    up.pick(blob('BB')); // B: 2 bytes, while A is in flight
    await tick();
    expect(sent).toHaveLength(2);
    sent[1]?.finish('file-B');
    sent[0]?.finish('file-A'); // A answers last
    await tick();
    expect(await up.settled()).toBe('file-B');
    expect(states.at(-1)).toEqual({ status: 'ready', preview: 'blob:2', fileId: 'file-B' });
    expect(states.some((s) => s.status === 'ready' && s.preview === 'blob:4')).toBe(false);
  });

  it('retries the photo that is still wanted, never the shrunk copy of the stale one', async () => {
    const { api, sent } = slowApi();
    const up = new ReceiptUpload(api, () => undefined, shrink, previews);
    up.pick(blob('AAAA'));
    await tick();
    up.pick(blob('BB'));
    await tick();
    sent[0]?.finish('file-A'); // A is stale and ends first
    sent[1]?.fail(); // B fails
    await tick();
    expect(await up.settled()).toBeNull();
    const again = up.retry();
    await tick();
    expect(await new Response(sent[2]?.file).text()).toBe('small-of-2'); // B's, not A's
    sent[2]?.finish('file-B2');
    expect(await again).toBe('file-B2');
  });

  it('a photo removed while it goes up stays removed', async () => {
    const { api, sent } = slowApi();
    const states: PhotoState[] = [];
    const up = new ReceiptUpload(api, (s) => states.push(s), shrink, previews);
    up.pick(blob('AAAA'));
    await tick();
    up.remove();
    sent[0]?.finish('file-A');
    await tick();
    expect(await up.settled()).toBeNull();
    expect(states.at(-1)).toEqual({ status: 'none' });
  });
});
