import { describe, expect, it, vi } from 'vitest';
import { type AlertEnv, alertEnabled, alertReady, setAlertEnabled } from './readyAlert';

/** TM-2108: the chime and the buzz, and the switch saved on the tablet. */
function envOf() {
  const kept = new Map<string, string>();
  const chime = vi.fn();
  const vibrate = vi.fn(() => true);
  const env: AlertEnv = {
    storage: {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => {
        kept.set(key, value);
      },
    },
    vibrate,
    chime,
  };
  return { env, chime, vibrate };
}

describe('the ready alert switch (TM-2108)', () => {
  it('is on until she turns it off, and then makes no sound and no buzz', () => {
    const { env, chime, vibrate } = envOf();
    expect(alertEnabled(env)).toBe(true);
    expect(alertReady(env)).toBe(true);
    expect(chime).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(200);
    setAlertEnabled(false, env);
    expect(alertEnabled(env)).toBe(false);
    expect(alertReady(env)).toBe(false);
    expect(chime).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('is kept on the tablet: a new reading of the storage sees it, and it can come back on', () => {
    const { env } = envOf();
    setAlertEnabled(false, env);
    expect(alertEnabled({ ...env })).toBe(false);
    setAlertEnabled(true, env);
    expect(alertEnabled(env)).toBe(true);
  });

  it('a tablet that cannot vibrate or keep a choice still works', () => {
    const { chime } = envOf();
    expect(alertReady({ storage: null, vibrate: null, chime })).toBe(true);
    expect(chime).toHaveBeenCalledTimes(1);
  });
});
