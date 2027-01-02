import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  ['change correction', S.pos.changeFix.typePin],
  ['cash movement', S.pos.cash.approvalTypePin],
  ['void', S.pos.voidSheet.typePin],
  ['sold out', S.pos.menu.mark.typePin],
  ['whole bill refund', S.pos.wholeRefund.typePin],
  ['change how it was paid', S.pos.changeMethod.typePin],
  ['walkout', S.pos.walkoutSheet.typePin],
];

// The screens under modules/pos that call those words (raise it with a new PIN sheet).
// #1580: Cocina's VouchSheet uses the sold-out words; #1679: the refund sheet asks too; #1810:
// and the "Corregir cambio" sheet; #1851: and "Devolver toda la cuenta"'s; #1831: ChangePinSheet
// ("Cambiar extras" that lowers the price) uses the void's words; #1829: the change-method
// sheet asks too; #1994: and "Se fue sin pagar"
const FILES_THAT_ASK = 18;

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

  // #1298: the words above are only right when each sheet hands them `pin.pickedName`; a sheet that
  // passed a name of its own would name a manager the waiter never picked.
  it('every sheet that asks for a PIN passes pickedName to its words', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith('.tsx')) files.push(path);
      }
    };
    walk(join(dirname(fileURLToPath(import.meta.url)), 'modules', 'pos'));
    const words =
      /\b(?:typePin|approvalTypePin|refundPin|lock\.wait|lock\.waitFor|waitFor)\(([^()]*)\)/g;
    const calls: { file: string; args: string }[] = [];
    for (const file of files) {
      for (const match of readFileSync(file, 'utf8').matchAll(words)) {
        calls.push({ file: file.slice(file.indexOf('modules')), args: match[1] ?? '' });
      }
    }
    // The sheets listed above all ask; none may be missed by a rename of these words.
    expect(new Set(calls.map((call) => call.file)).size).toBe(FILES_THAT_ASK);
    expect(calls.filter((call) => call.args.trim() !== 'pin.pickedName')).toEqual([]);
  });

  it('the join sheet hint for a reopened bill names no manager either', () => {
    expect(S.pos.transferSheet.mergeManagerReopened).not.toMatch(/escribe tu PIN/);
  });
});
