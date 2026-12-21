import { describe, expect, it } from 'vitest';
import { S } from './strings';

// #1295: every PIN box a manager may answer says "Pide a un gerente que escriba su PIN ..." until
// the waiter picks a person; it then names that person.
const asks: [string, (name: string) => string][] = [
  ['refund', S.pos.qr.refundPin],
  ['price approval', S.pos.item.approvalTypePin],
  ['big tip', S.pos.pay.bigTip.typePin],
  ['cancel bill', S.pos.cancelSheet.typePin],
  ['join', S.pos.transferSheet.typePin],
  ['discount', S.pos.discount.typePin],
  ['reopen', S.pos.reopenSheet.typePin],
  ['reverse payment', S.pos.reversePayment.typePin],
  ['cash movement', S.pos.cash.approvalTypePin],
  ['void', S.pos.voidSheet.typePin],
  ['sold out', S.pos.menu.mark.typePin],
];

describe('PIN boxes name no one the waiter did not pick', () => {
  for (const [what, ask] of asks) {
    it(what, () => {
      expect(ask('')).toMatch(/^Pide a un gerente que escriba su PIN/);
      expect(ask('Marisol')).toMatch(/^Marisol, escribe tu PIN/);
    });
  }

  it('the countdown names no one either', () => {
    expect(S.lock.waitFor('')).toBe('Se puede intentar de nuevo en');
    expect(S.lock.waitFor('Marisol')).toBe(S.lock.wait('Marisol'));
  });

  it('the join sheet hint for a reopened bill names no manager either', () => {
    expect(S.pos.transferSheet.mergeManagerReopened).not.toMatch(/escribe tu PIN/);
  });
});
