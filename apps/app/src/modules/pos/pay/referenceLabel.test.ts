import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';

/**
 * #1770 (waiter loop r38 nit): a transfer cannot be charged without its clave de rastreo, so the
 * field's label says it is required from the start, as the card's says "(opcional)".
 */
describe("the payment reference's label (#1770)", () => {
  it('says the transfer key is required, and the card reference optional', () => {
    expect(S.pos.pay.referenceLabel.transfer).toBe(
      'Clave de rastreo de la transferencia (obligatoria)',
    );
    expect(S.pos.pay.referenceLabel.card).toMatch(/\(opcional\)$/);
  });
});
