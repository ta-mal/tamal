import { describe, expect, it } from 'vitest';
import { doneButtonClasses } from './doneButtons';

// TM-1895 (waiter loop r66): after a partial payment "Cobrar el resto" is the main button.
describe('doneButtonClasses', () => {
  it('makes "Cobrar el resto" primary and "Listo" secondary while a balance remains', () => {
    const c = doneButtonClasses(1500);
    expect(c.rest).toContain('btn-primary');
    expect(c.finish).toContain('btn-outline');
    expect(c.finish).not.toContain('btn-primary');
  });

  it('makes "Listo" primary when nothing is left', () => {
    const c = doneButtonClasses(0);
    expect(c.finish).toContain('btn-primary');
    expect(c.rest).not.toContain('btn-primary');
  });
});
