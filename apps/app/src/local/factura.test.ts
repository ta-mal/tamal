import { describe, expect, it } from 'vitest';
import {
  emailProblem,
  isGenericRfc,
  normalizeRfc,
  postalProblem,
  rfcProblem,
} from './factura';

describe('the factura data rules (the same as tamal_contracts.factura)', () => {
  it('takes a persona moral (12) and a persona física (13) RFC', () => {
    expect(rfcProblem('EKU9003173C9')).toBeNull(); // SAT's published test RFC, 12
    expect(rfcProblem('TACO900101AB1')).toBeNull(); // 13
    expect(rfcProblem('Ñ&A900101AB1')).toBeNull();
  });

  it('refuses a bad length, a bad date and a missing RFC', () => {
    expect(rfcProblem('')).not.toBeNull();
    expect(rfcProblem('EKU9003173C')).not.toBeNull(); // 11
    expect(rfcProblem('TACOS900101AB1X')).not.toBeNull(); // 15
    expect(rfcProblem('TACO901301AB1')).not.toBeNull(); // month 13
    expect(rfcProblem('TACO900132AB1')).not.toBeNull(); // day 32
    expect(rfcProblem('TACO900100AB1')).not.toBeNull(); // day 00
    expect(rfcProblem('1ACO900101AB1')).not.toBeNull(); // digit where a letter goes
  });

  it('normalises what is typed: upper case, no spaces', () => {
    expect(normalizeRfc('  taco 900101ab1 ')).toBe('TACO900101AB1');
    expect(rfcProblem('taco900101ab1')).toBeNull();
  });

  it('accepts the generic RFCs and knows them', () => {
    expect(rfcProblem('XAXX010101000')).toBeNull();
    expect(rfcProblem('XEXX010101000')).toBeNull();
    expect(isGenericRfc('xaxx010101000')).toBe(true);
    expect(isGenericRfc('XEXX010101000')).toBe(true);
    expect(isGenericRfc('TACO900101AB1')).toBe(false);
  });

  it('checks the email', () => {
    expect(emailProblem('guest@taqueria.example')).toBeNull();
    expect(emailProblem(' guest@taqueria.example ')).toBeNull();
    expect(emailProblem('')).not.toBeNull();
    expect(emailProblem('guest@taqueria')).not.toBeNull();
    expect(emailProblem('gu est@taqueria.example')).not.toBeNull();
    expect(emailProblem(`${'a'.repeat(250)}@b.example`)).not.toBeNull();
  });

  it('checks the postal code only when given', () => {
    expect(postalProblem('')).toBeNull();
    expect(postalProblem('  ')).toBeNull();
    expect(postalProblem('44100')).toBeNull();
    expect(postalProblem('4410')).not.toBeNull();
    expect(postalProblem('441001')).not.toBeNull();
    expect(postalProblem('4410a')).not.toBeNull();
  });
});
