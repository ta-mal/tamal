import { useEffect, useRef } from 'react';

/**
 * TM-2140 (proposed, recommended default; waiter loop r127): the tablet's system Back gesture
 * (Android's Back) steps back inside the POS instead of leaving it. The app keeps one history
 * entry of its own on top of the one it was opened with (the guard). A Back pops the guard and
 * lands here; the answer is always one of three, and the guard is put back before anything else
 * so the next Back is caught too:
 *
 * - a screen or sheet that asked to answer Back does what its own back button does (an order
 *   goes back to the tables with the question about unsent dishes; a sheet closes);
 * - with nothing to answer, the first Back says "Toca Atrás otra vez para salir" and a second one
 *   within `EXIT_WINDOW_MS` really leaves (the guard is not put back and the browser goes back).
 *
 * History never carries a screen, so Back can never open a closed order or a paid bill again,
 * and there is never a Forward entry to step into (every Back writes a fresh guard).
 */
export const EXIT_WINDOW_MS = 2_000;

/** What answers Back: a sheet (`SHEET`) before the screen under it (`SCREEN`). */
export const SHEET = 2;
export const SCREEN = 1;

export interface BackEnv {
  now: () => number;
  /** Put the guard entry back on top of the history. */
  keep: () => void;
  /** Really go back (leave the app). */
  leave: () => void;
  /** Say "Toca Atrás otra vez para salir". */
  hint: () => void;
  /** Close a modal that did not ask to answer Back; true when there was one. */
  closeModal: () => boolean;
}

export type BackOutcome = 'answered' | 'hinted' | 'left';

interface Answer {
  level: number;
  run: () => void;
}

export function createBackGesture(env: BackEnv) {
  const answers: Answer[] = [];
  let hintedAt: number | null = null;
  return {
    /** Answer Back at `level` while mounted; the highest level, and the latest of it, answers. */
    add(run: () => void, level: number): () => void {
      const answer = { level, run };
      answers.push(answer);
      return () => {
        const at = answers.indexOf(answer);
        if (at >= 0) answers.splice(at, 1);
      };
    },
    /** One Back was pressed. */
    press(): BackOutcome {
      let top: Answer | undefined;
      for (const each of answers) if (top === undefined || each.level >= top.level) top = each;
      // A sheet first; then any other modal that is open (the navigation's "Más", "Salir"); then
      // the screen under them.
      if (top !== undefined && top.level >= SHEET) {
        hintedAt = null;
        env.keep();
        top.run();
        return 'answered';
      }
      if (env.closeModal()) {
        hintedAt = null;
        env.keep();
        return 'answered';
      }
      if (top !== undefined) {
        hintedAt = null;
        env.keep();
        top.run();
        return 'answered';
      }
      const now = env.now();
      if (hintedAt !== null && now - hintedAt <= EXIT_WINDOW_MS) {
        hintedAt = null;
        env.leave();
        return 'left';
      }
      hintedAt = now;
      env.keep();
      env.hint();
      return 'hinted';
    },
  };
}

interface GuardState {
  tamalGuard: true;
}

function isGuard(state: unknown): state is GuardState {
  return typeof state === 'object' && state !== null && 'tamalGuard' in state;
}

const hintListeners = new Set<() => void>();

export const backGesture = createBackGesture({
  now: () => Date.now(),
  keep: () => {
    window.history.pushState({ tamalGuard: true } satisfies GuardState, '');
  },
  leave: () => {
    window.history.back();
  },
  hint: () => {
    hintListeners.forEach((listen) => {
      listen();
    });
  },
  closeModal: () => {
    const open = document.querySelector('dialog[open]');
    if (!(open instanceof HTMLDialogElement)) return false;
    open.close();
    return true;
  },
});

let pressing = false;

/**
 * True while a Back answered by the app is being delivered. The entry it lands on is the one the
 * app was opened with, whose address may predate what a screen kept with `replaceState`
 * (`useUrlParam`): such a screen must not read it as its own step back.
 */
export function backIsPressing(): boolean {
  return pressing;
}

/** Listen for "say it": the hint to press Back again. Returns how to stop. */
export function onExitHint(listen: () => void): () => void {
  hintListeners.add(listen);
  return () => {
    hintListeners.delete(listen);
  };
}

/** While a person is signed in: keep the guard entry and answer every Back that pops it. */
export function useBackGuard(): void {
  useEffect(() => {
    // After a reload, or a way back from the manager's page, the guard may already be there.
    if (!isGuard(window.history.state)) {
      window.history.pushState({ tamalGuard: true } satisfies GuardState, '');
    }
    const onPop = (event: PopStateEvent) => {
      if (isGuard(event.state)) return;
      pressing = true;
      window.setTimeout(() => {
        pressing = false;
      }, 0);
      // A second Back in a row goes back past the app. If nothing is before it (an installed app
      // opened on its own), that does nothing: stop answering, so the next Back is the system's.
      if (backGesture.press() === 'left') window.removeEventListener('popstate', onPop, true);
    };
    // Capture: before the screens' own `popstate` listeners, which then see `backIsPressing()`.
    window.addEventListener('popstate', onPop, true);
    return () => {
      window.removeEventListener('popstate', onPop, true);
    };
  }, []);
}

/** A screen or sheet that answers the system Back by doing what its own back button does. */
export function useBackAnswer(run: (() => void) | null, level: number): void {
  const latest = useRef(run);
  latest.current = run;
  const active = run !== null;
  useEffect(() => {
    if (!active) return undefined;
    return backGesture.add(() => {
      latest.current?.();
    }, level);
  }, [active, level]);
}
