import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Centavos } from '@tamal/api-client';
import { S } from '../../../strings';
import { SafeDropSheet } from './SafeDropSheet';

const T = S.pos.cash;

/** The sheet as it first opens on a drawer that should hold $3,250.00 over a $1,000.00 float. */
function sheet(seesCash: boolean): string {
  return renderToStaticMarkup(
    <SafeDropSheet
      cashNow={325000 as Centavos}
      float={100000 as Centavos}
      seesCash={seesCash}
      authority={null}
      onSave={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );
}

describe('the safe drop sheet keeps the count blind (#1666, #1669)', () => {
  it('a cashier sees no figure of the drawer and no "Todo menos fondo": she drops what she counts', () => {
    const html = sheet(false);
    expect(html).not.toContain(T.cashNow);
    expect(html).not.toContain('$3,250.00');
    // #1669: all but the float ($2,250.00) would tell the drawer the moment it is saved, and
    // would move a shortage into the safe: not offered, nor its amount
    expect(html).not.toContain(T.safeDropRest);
    expect(html).not.toContain('$2,250.00');
    expect(html).toContain(T.safeDropCount);
    // the quick amounts are the same for everyone
    expect(html).toContain('$500.00');
    expect(html).toContain('$1,000.00');
    expect(html).toContain('$2,000.00');
  });

  it('a manager sees the cash now and what "Todo menos fondo" takes, as #1656 built it', () => {
    const html = sheet(true);
    expect(html).toContain(`${T.cashNow}: $3,250.00`);
    expect(html).toContain(T.safeDropRest);
    expect(html).toContain('$2,250.00');
    expect(html).not.toContain(T.safeDropCount);
  });
});
