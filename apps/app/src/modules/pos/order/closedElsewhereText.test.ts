import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { DEVICE_A, DEVICE_B, r96, r96BRangMore } from '../closedDue.testing';
import { closedElsewhereText } from './closedElsewhere';

const AGAIN = 'No lo vuelvas a pedir ni a cobrar en otra cuenta.';

describe('the panel when another tablet closed the bill (#1988, waiter loop r96)', () => {
  it('tells tablet A its offline Gringa was never charged, and that it was saved', () => {
    expect(closedElsewhereText(r96().merged, DEVICE_A)).toEqual({
      due: `Falta cobrar $65.00: 1 Gringa. ${AGAIN}`,
      note: 'Lo que agregaste aquí se guardó y el gerente lo revisa.',
    });
  });

  it('says what is owed without "lo que agregaste" on a tablet that added none of it', () => {
    // a third tablet that had the bill open: the dish owed is A's
    expect(closedElsewhereText(r96().merged, id(902))).toEqual({
      due: `Falta cobrar $65.00: 1 Gringa. ${AGAIN}`,
      note: 'Se guardó en la cuenta y el gerente lo revisa.',
    });
  });

  it('names A’s Gringa, not the Cerveza B rang later at its price and charged', () => {
    expect(closedElsewhereText(r96BRangMore(), DEVICE_A)).toEqual({
      due: `Falta cobrar $65.00: 1 Gringa. ${AGAIN}`,
      note: 'Lo que agregaste aquí se guardó y el gerente lo revisa.',
    });
    expect(closedElsewhereText(r96BRangMore(), DEVICE_B).note).toBe(
      'Se guardó en la cuenta y el gerente lo revisa.',
    );
  });

  it('says the amount alone when the dishes owed cannot be told', () => {
    expect(closedElsewhereText(r96(2000).merged, DEVICE_A).due).toBe(
      `Falta cobrar $70.00 en esta cuenta. ${AGAIN}`,
    );
  });

  it('keeps the design words on a bill closed paid in full', () => {
    expect(closedElsewhereText(r96().closedByB, DEVICE_A)).toEqual({
      due: null,
      note: 'Ya no se puede agregar nada a esta cuenta.',
    });
  });
});
