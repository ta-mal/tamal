import { centavos, type PosStaff, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { ANA, id } from './fixtures.testing';
import { recountAlone, recountApprovers } from './recountPin';

/**
 * TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): a closer who may
 * reopen and is the only person with a PIN here who may allows her own recount with her own PIN.
 * The tablet offers it by its staff list; the server decides again from its own records.
 */
const MAYA: PosStaff = {
  ...ANA,
  id: id(322),
  display_name: 'Maya',
  role: 'manager',
  permissions: ['pos.sell', 'pos.shift', 'pos.reopen'],
};
const LUIS: PosStaff = { ...MAYA, id: id(323), display_name: 'Luis' };
const BETO: PosStaff = {
  ...ANA,
  id: id(321),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.shift'],
};

const closedBy = (who: PosStaff): Shift => ({
  id: 's1',
  location_id: 'l1',
  device_id: 'd1',
  business_date: '2026-12-31',
  opened_at: '2026-12-31T20:00:00Z',
  opened_by: who.id,
  opening_float: centavos(10000),
  status: 'closed',
  updated_at: '2026-12-31T23:00:00Z',
  close: {
    at: '2026-12-31T23:00:00Z',
    by: who.id,
    counted: [],
    counted_cash: centavos(5000),
    expected_cash: centavos(10000),
    difference: centavos(-5000),
  },
});

describe('the only manager with a PIN recounts with her own (TM-2264)', () => {
  it('offers her own PIN when no other manager with a PIN is here', () => {
    const shift = closedBy(MAYA);
    expect(recountApprovers(shift, MAYA.id, [MAYA])).toEqual([MAYA]);
    expect(recountAlone(shift, MAYA.id, [MAYA])).toBe(true);
  });

  it('offers only the other manager when there is one', () => {
    const shift = closedBy(MAYA);
    expect(recountApprovers(shift, MAYA.id, [MAYA, LUIS])).toEqual([LUIS]);
    expect(recountAlone(shift, MAYA.id, [MAYA, LUIS])).toBe(false);
  });

  it('a cashier with no manager here has nobody, never herself', () => {
    const shift = closedBy(BETO);
    expect(recountApprovers(shift, BETO.id, [])).toEqual([]);
    expect(recountAlone(shift, BETO.id, [])).toBe(false);
  });

  it('a manager counting another person’s shift needs nobody', () => {
    expect(recountApprovers(closedBy(BETO), MAYA.id, [MAYA])).toBeNull();
    expect(recountAlone(closedBy(BETO), MAYA.id, [MAYA])).toBe(false);
  });
});
