import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { JoinedToast } from './JoinedToast';

describe('JoinedToast (TM-2197)', () => {
  it('says where the bill went and that a join cannot be undone, with no Deshacer', () => {
    const markup = renderToStaticMarkup(
      <JoinedToast notice={{ from: 'Mesa 6', to: 'Mesa 5' }} onGone={() => undefined} />,
    );
    expect(markup).toContain('Mesa 6 pasó a Mesa 5. Unir no se puede deshacer.');
    expect(markup).not.toContain('Deshacer</button>');
  });

  it('keeps its live region mounted and empty with no notice', () => {
    const markup = renderToStaticMarkup(<JoinedToast notice={null} onGone={() => undefined} />);
    expect(markup).toContain('data-testid="joined-toast"');
    expect(markup).not.toContain('pos-toast"');
  });
});
