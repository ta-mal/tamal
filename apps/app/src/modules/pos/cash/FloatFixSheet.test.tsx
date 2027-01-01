import type { PosStaff } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Authority } from '../../../pin/authority';
import { S } from '../../../strings';
import { FloatFixSheet } from './FloatFixSheet';

// TM-2258 ("fondo-corregir"): "Corregir fondo" asks the right amount and why ("Error de captura"
// already picked). A PIN-signed manager saves with "Guardar"; anyone else has a manager's PIN
// save it (no "Guardar"), and the sheet shows no amount of the drawer to her.
const T = S.pos.cash;
const MAYA = { id: 'm1', display_name: 'Maya', pin: { digits: 4 } } as unknown as PosStaff;

const authority = {
  managers: [MAYA],
  reopeners: [MAYA],
  priceApprovers: [],
  cashApprovers: [MAYA],
  waitOf: () => Promise.resolve(0),
  ask: () => Promise.reject(new Error('not used')),
  waitOfAny: () => Promise.resolve(0),
  askAny: () => Promise.reject(new Error('not used')),
} as unknown as Authority;

const sheet = (mayAlone: boolean) =>
  renderToStaticMarkup(
    <FloatFixSheet
      mayAlone={mayAlone}
      authority={authority}
      onSave={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the "Corregir fondo" sheet (TM-2258)', () => {
  it('a manager types the amount, "Error de captura" is already picked, and "Guardar" saves: no PIN', () => {
    const html = sheet(true);
    expect(html).toContain(T.floatFixTitle);
    expect(html).toContain(T.floatLabel);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Error de captura</);
    expect(html).toContain('>Otro<');
    expect(html).toContain(`>${T.save}</button>`);
    expect(html).not.toContain(T.approvalWho);
  });

  it('anyone else gets the manager PIN step and no "Guardar"; the sheet shows no amount', () => {
    const html = sheet(false);
    expect(html).toContain(T.approvalWho);
    expect(html).toContain('>Maya<');
    expect(html).not.toContain(`>${T.save}</button>`);
    expect(html).not.toMatch(/\$\d/);
  });
});
