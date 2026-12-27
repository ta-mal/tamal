/** What one ask for the staff list came to. `skipped`: asked less than 15 seconds ago. */
export type PickerRefreshResult = 'ok' | 'failed' | 'skipped';

/** The picker asks for the staff list at most this often by itself. */
export const PICKER_REFRESH_MS = 15_000;

interface Options {
  now: () => number;
  /** A sync cycle (its pull carries the staff that changed). True when it got through. */
  pull: () => Promise<boolean>;
  /** The staff list downloaded whole. True when it got through. */
  download: () => Promise<boolean>;
  everyMs?: number;
}

const settled = (p: Promise<boolean>): Promise<boolean> => p.catch(() => false);

/**
 * #1764 ("personal-al-momento"): the "¿Quién eres?" picker asks for the staff list each time it
 * shows (`refresh(false)`): a pull, at most once every 15 seconds, one at a time; the list the
 * tablet holds shows meanwhile. "¿No apareces? Actualizar" (`refresh(true)`) asks at once,
 * after one on its way, and also downloads the staff whole, in case a pull was lost. Nothing
 * here throws: a failure is `failed`, and the list the tablet holds keeps working.
 */
export function createPickerRefresh(
  options: Options,
): (force: boolean) => Promise<PickerRefreshResult> {
  const everyMs = options.everyMs ?? PICKER_REFRESH_MS;
  let last = -Infinity;
  let running: Promise<PickerRefreshResult> | null = null;

  const run = (force: boolean): Promise<PickerRefreshResult> => {
    last = options.now();
    const asks = [settled(options.pull()), ...(force ? [settled(options.download())] : [])];
    const done = Promise.all(asks).then((got) => (got.some(Boolean) ? 'ok' : 'failed'));
    const mine: Promise<PickerRefreshResult> = done.finally(() => {
      if (running === mine) running = null;
    });
    running = mine;
    return mine;
  };

  return (force) => {
    if (running !== null) {
      return force ? running.then(() => run(true)) : Promise.resolve('skipped');
    }
    if (!force && options.now() - last < everyMs) return Promise.resolve('skipped');
    return run(force);
  };
}
