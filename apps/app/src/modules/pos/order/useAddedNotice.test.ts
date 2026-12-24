import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, render } from './hookHarness.testing';
import { useAddedNotice } from './useAddedNotice';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hookHarness.testing')).hooks,
}));

const undone: string[] = [];
const undoOne = (rowKey: string) => {
  undone.push(rowKey);
};
const screen = () => render(() => useAddedNotice(undoOne, () => undefined));
const one = (name: string) => (rowKey: string) => ({
  rowKey,
  text: `1 × ${name} en el pedido`,
  kind: 'one' as const,
});

beforeEach(() => {
  mount();
  undone.length = 0;
});

describe('useAddedNotice: a save that lands after Deshacer (#1204)', () => {
  it('shows the notice when its save lands', () => {
    const done = screen().later(one('Taco'));
    done('row-1');
    expect(screen().added?.rowKey).toBe('row-1');
  });

  it('the second tap saved after Deshacer does not bring the notice back', () => {
    // Two quick taps: each has its callback, the saves have not finished.
    const first = screen().later(one('Taco'));
    const second = screen().later(one('Taco'));
    first('row-1');
    expect(screen().added).not.toBeNull();
    // Deshacer is pressed before the second save lands.
    screen().undo('row-1');
    expect(undone).toEqual(['row-1']);
    expect(screen().added).toBeNull();
    second('row-1');
    expect(screen().added).toBeNull();
  });

  it('a tap made after Deshacer still shows its notice', () => {
    screen().undo('row-1');
    const next = screen().later(one('Taco'));
    next('row-2');
    expect(screen().added?.rowKey).toBe('row-2');
  });

  it('a sheet that dismisses the notice also drops a save still waiting', () => {
    const waiting = screen().later(one('Taco'));
    screen().clear();
    waiting('row-1');
    expect(screen().added).toBeNull();
  });
});
