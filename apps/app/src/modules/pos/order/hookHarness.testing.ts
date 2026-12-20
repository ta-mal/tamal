/**
 * A tiny stand-in for React's hooks, for tests that must choose WHEN things happen (the app has
 * no DOM test library). It keeps the two orderings a race between a tap and an effect turns on:
 *
 * - a handler (a callback the hook returned) belongs to the render that made it, so a tap uses
 *   the state of the last render, not of a later one;
 * - a `useEffect` does not run at its render: it waits (React runs it after the paint) and runs
 *   before the next render at the latest, or when the test calls `flushEffects`.
 *
 * A state update is kept at once and seen by the next `render`; the test renders when React
 * would (after a tap or an effect that set state).
 */

type Deps = readonly unknown[] | undefined;

interface Harness {
  slots: unknown[];
  index: number;
  effects: (() => void)[];
}

const h: Harness = { slots: [], index: 0, effects: [] };

function changed(before: Deps, after: Deps): boolean {
  if (before === undefined || after === undefined) return true;
  return before.length !== after.length || before.some((value, i) => !Object.is(value, after[i]));
}

function slot<T>(make: () => T): { i: number; value: T } {
  const i = h.index++;
  if (!(i in h.slots)) h.slots[i] = make();
  return { i, value: h.slots[i] as T };
}

function useState<T>(initial: T | (() => T)): [T, (next: T | ((before: T) => T)) => void] {
  const { i, value } = slot(() =>
    typeof initial === 'function' ? (initial as () => T)() : initial,
  );
  const set = (next: T | ((before: T) => T)) => {
    h.slots[i] = typeof next === 'function' ? (next as (before: T) => T)(h.slots[i] as T) : next;
  };
  return [value, set];
}

function useRef<T>(initial: T): { current: T } {
  return slot(() => ({ current: initial })).value;
}

function useMemo<T>(make: () => T, deps: Deps): T {
  const { i, value } = slot<{ deps: Deps; value: T } | null>(() => null);
  if (value !== null && !changed(value.deps, deps)) return value.value;
  const made = make();
  h.slots[i] = { deps, value: made };
  return made;
}

function useCallback<T>(callback: T, deps: Deps): T {
  return useMemo(() => callback, deps);
}

type Effect = () => (() => void) | undefined;

function useEffect(effect: Effect, deps: Deps): void {
  const { i, value } = slot<{ deps: Deps; cleanup?: () => void } | null>(() => null);
  if (value !== null && !changed(value.deps, deps)) return;
  h.effects.push(() => {
    value?.cleanup?.();
    const cleanup = effect();
    h.slots[i] = { deps, cleanup: cleanup ?? undefined };
  });
  // The deps are kept now so a second render before the effect runs does not queue it twice.
  h.slots[i] = { deps, cleanup: value?.cleanup };
}

/** The hooks the test hands to `vi.mock('react')`. */
export const hooks = { useState, useRef, useMemo, useCallback, useEffect };

/** Runs the effects the renders so far left waiting, as React does after the paint. */
export function flushEffects(): void {
  while (h.effects.length > 0) {
    const waiting = h.effects;
    h.effects = [];
    for (const run of waiting) run();
  }
}

/** Renders the hook once (after the effects waiting from before, as React does). */
export function render<T>(hook: () => T): T {
  flushEffects();
  h.index = 0;
  return hook();
}

/** Starts a fresh component: no state, no effects waiting. */
export function mount(): void {
  h.slots = [];
  h.index = 0;
  h.effects = [];
}
