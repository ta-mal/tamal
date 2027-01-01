/**
 * TM-2108 (proposed, recommended default, waiter loop r117): the short chime and the vibration
 * that go with the "Mesa 4 lista" line. On by default; the switch in Mi turno is saved on this
 * tablet (localStorage), never on the server. The browser lets a page make sound only after a
 * tap, which the PIN sign-in is; a refusal is silent, never an error.
 */

const KEY = 'tamal.readyAlert';

export interface AlertEnv {
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  vibrate: ((pattern: number) => boolean) | null;
  chime: (() => void) | null;
}

let context: AudioContext | null = null;

/** Wake the sound on a tap (a page may play only after one); called on the first pointer press. */
export function primeSound(): void {
  try {
    context ??= new AudioContext();
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
  } catch {
    // No Web Audio here: the line and the dot still tell her.
  }
}

/** Two soft notes, about a third of a second. */
function beep(): void {
  const ctx = context;
  if (ctx?.state !== 'running') return;
  const start = ctx.currentTime;
  for (const [index, hz] of [880, 1175].entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const from = start + index * 0.15;
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, from);
    gain.gain.exponentialRampToValueAtTime(0.25, from + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, from + 0.14);
    osc.connect(gain).connect(ctx.destination);
    osc.start(from);
    osc.stop(from + 0.16);
  }
}

function browserEnv(): AlertEnv {
  let storage: AlertEnv['storage'] = null;
  try {
    storage = window.localStorage;
  } catch {
    // Storage blocked: the switch stays on, as by default.
  }
  const vibrate =
    typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'
      ? (pattern: number) => navigator.vibrate(pattern)
      : null;
  return { storage, vibrate, chime: beep };
}

/** Whether the tablet makes sound and vibrates for a ready dish; true until she turns it off. */
export function alertEnabled(env: AlertEnv = browserEnv()): boolean {
  try {
    return env.storage?.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setAlertEnabled(on: boolean, env: AlertEnv = browserEnv()): void {
  try {
    env.storage?.setItem(KEY, on ? 'on' : 'off');
  } catch {
    // Storage full or blocked: the choice lasts until the page closes at most.
  }
}

/** One chime and one 200 ms buzz, unless she turned them off. */
export function alertReady(env: AlertEnv = browserEnv()): boolean {
  if (!alertEnabled(env)) return false;
  try {
    env.chime?.();
    env.vibrate?.(200);
  } catch {
    // A refused sound or buzz is not an error.
  }
  return true;
}
