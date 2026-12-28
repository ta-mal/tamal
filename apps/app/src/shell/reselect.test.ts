import { describe, expect, it } from 'vitest';
import { goTo, reselectHandlers } from './reselect';

/**
 * Waiter loop r45 nit (#1806): the rail's "Mesas" did nothing while an order was open (it was
 * already the current place). The tap on the current place now asks the screen on top to go back
 * to its start, the way its own back button does; any other place is just chosen.
 */
describe('a tap on the place already on screen (#1806)', () => {
  it('asks the screen on top to go back, and still chooses the place', () => {
    const went: string[] = [];
    const backs: string[] = [];
    const stop = reselectHandlers.add(() => backs.push('order'));
    goTo('floor', 'floor', (key) => went.push(key));
    expect(backs).toEqual(['order']);
    expect(went).toEqual(['floor']);
    stop();
  });

  it('a tap on another place asks no screen to go back', () => {
    const backs: string[] = [];
    const stop = reselectHandlers.add(() => backs.push('order'));
    goTo('mine', 'floor', () => undefined);
    expect(backs).toEqual([]);
    stop();
  });

  it('only the screen that asked last goes back, and none once it stopped asking', () => {
    const backs: string[] = [];
    const stopOld = reselectHandlers.add(() => backs.push('old'));
    const stopNew = reselectHandlers.add(() => backs.push('new'));
    goTo('floor', 'floor', () => undefined);
    stopNew();
    goTo('floor', 'floor', () => undefined);
    stopOld();
    goTo('floor', 'floor', () => undefined);
    expect(backs).toEqual(['new', 'old']);
  });
});
