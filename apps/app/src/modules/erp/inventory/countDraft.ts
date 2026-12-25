/**
 * A count half typed, by branch. It is kept on the device, so reloading the page, or a phone that
 * closes it, loses nothing. After 12 hours it is another shift's count: the stock has moved.
 */
const LASTS_MS = 12 * 60 * 60 * 1000;
const keyOf = (place: string) => `tamal.count.${place}`;

/** Ingredient id to what was typed. Empty when there is none, or it is old or not understood. */
export function readDraft(place: string): ReadonlyMap<string, string> {
  try {
    const { at, typed } = JSON.parse(window.localStorage.getItem(keyOf(place)) ?? '{}') as {
      at?: unknown;
      typed?: unknown;
    };
    if (typeof at !== 'number' || Date.now() - at > LASTS_MS || !Array.isArray(typed)) {
      return new Map();
    }
    return new Map(
      typed.filter(
        (e): e is [string, string] =>
          Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string',
      ),
    );
  } catch {
    return new Map();
  }
}

export function keepDraft(place: string, typed: ReadonlyMap<string, string>): void {
  try {
    if (typed.size === 0) window.localStorage.removeItem(keyOf(place));
    else {
      window.localStorage.setItem(
        keyOf(place),
        JSON.stringify({ at: Date.now(), typed: [...typed] }),
      );
    }
  } catch {
    // Storage refused: the count lasts while its screen is open.
  }
}

export const hasDraft = (place: string): boolean => readDraft(place).size > 0;
