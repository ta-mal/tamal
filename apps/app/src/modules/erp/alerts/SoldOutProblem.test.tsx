import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { refusals } from '../../../local/availability';
import { S } from '../../../strings';
import { SoldOutProblem } from './SoldOutProblem';

const html = (problem: string | null = null) =>
  renderToStaticMarkup(<SoldOutProblem problem={problem} />);

describe('what went wrong with a mark made from Alertas (TM-2289)', () => {
  afterEach(() => {
    refusals.say(null);
  });

  it('says nothing when nothing went wrong', () => {
    expect(html()).toBe('');
  });

  it('says the server’s refusal, with a way to dismiss it', () => {
    refusals.say('El servidor no aceptó agotar Guacamole.');
    const page = html();
    expect(page).toContain('El servidor no aceptó agotar Guacamole.');
    expect(page).toContain(S.pos.menu.mark.refusedOk);
    refusals.say(null);
    expect(html()).toBe('');
  });

  it('says its own problem first', () => {
    refusals.say('Rechazado.');
    const page = html(S.pos.menu.mark.failed);
    expect(page).toContain(S.pos.menu.mark.failed);
    expect(page).not.toContain('Rechazado.');
  });
});
