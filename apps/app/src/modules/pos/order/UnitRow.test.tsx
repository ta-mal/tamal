import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { UnitRow } from './UnitRow';

describe('the "¿A cuántos?" row (#1865)', () => {
  const html = (units: number) =>
    renderToStaticMarkup(<UnitRow units={units} onPick={() => undefined} />);

  it('asks how many, with a number for each unit and the last one "todos", preselected', () => {
    const markup = html(3);
    expect(markup).toContain('¿A cuántos?');
    expect(markup).toContain('>1<');
    expect(markup).toContain('>2<');
    expect(markup).toContain('3 (todos)');
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(1);
  });
});
