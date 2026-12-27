import { describe, expect, it } from 'vitest';
import { createPickerRefresh } from './pickerRefresh';

/**
 * #1764 ("personal-al-momento"): the "¿Quién eres?" picker asks for the staff list each time it
 * shows, at most once every 15 seconds (a pull, cheap), without waiting for it; "¿No apareces?
 * Actualizar" asks at once and also downloads the staff whole. The clock is the test's own.
 */

function setup(answers: { pull?: boolean; download?: boolean } = {}) {
  let now = 1_000_000;
  const calls: string[] = [];
  const refresh = createPickerRefresh({
    now: () => now,
    pull: () => {
      calls.push('pull');
      return Promise.resolve(answers.pull ?? true);
    },
    download: () => {
      calls.push('download');
      return Promise.resolve(answers.download ?? true);
    },
  });
  return {
    refresh,
    calls,
    wait: (ms: number) => {
      now += ms;
    },
  };
}

describe('the picker asks for the staff list when it shows (#1764)', () => {
  it('pulls when the picker opens, then not again for 15 seconds', async () => {
    const { refresh, calls, wait } = setup();
    expect(await refresh(false)).toBe('ok');
    wait(14_000);
    expect(await refresh(false)).toBe('skipped');
    wait(1_000);
    expect(await refresh(false)).toBe('ok');
    expect(calls).toEqual(['pull', 'pull']);
  });

  it('"Actualizar" asks at once, inside the 15 seconds, and downloads the staff too', async () => {
    const { refresh, calls, wait } = setup();
    await refresh(false);
    wait(2_000);
    expect(await refresh(true)).toBe('ok');
    expect(calls).toEqual(['pull', 'pull', 'download']);
  });

  it('says it failed only when neither the pull nor the download got through', async () => {
    expect(await setup({ pull: false, download: false }).refresh(true)).toBe('failed');
    expect(await setup({ pull: false, download: true }).refresh(true)).toBe('ok');
    expect(await setup({ pull: false }).refresh(false)).toBe('failed');
  });

  it('a throw counts as a failure, never an error on the screen', async () => {
    const refresh = createPickerRefresh({
      now: () => 0,
      pull: () => Promise.reject(new Error('offline')),
      download: () => Promise.reject(new Error('offline')),
    });
    expect(await refresh(true)).toBe('failed');
  });

  it('two opens at once share one pull', async () => {
    const { refresh, calls } = setup();
    const [a, b] = await Promise.all([refresh(false), refresh(false)]);
    expect([a, b]).toEqual(['ok', 'skipped']);
    expect(calls).toEqual(['pull']);
  });
});
