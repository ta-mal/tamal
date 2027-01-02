import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cleanName,
  type HoldFact,
  holdStands,
  type ServiceFact,
  serviceStands,
} from './tableMarks';

/**
 * #1923 (proposed, "apartar-mesa"): the tablet's rule of which hold and which service mark of a
 * table stand, run against the contract's shared cases (the same file the server's rule, the
 * mock and the database run).
 */
interface HoldCase {
  held: boolean;
  held_for?: string | null;
  name?: string | null;
  at: string;
  by: string;
}
interface ServiceCase {
  out: boolean;
  at: string;
  by: string;
}
const vectors = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/table_marks.json', import.meta.url),
    'utf8',
  ),
) as {
  hold_stands: { name: string; held: HoldCase | null; incoming: HoldCase; stands: boolean }[];
  hold_orders: { name: string; marks: HoldCase[]; ends: HoldCase }[];
  service_stands: {
    name: string;
    held: ServiceCase | null;
    incoming: ServiceCase;
    stands: boolean;
  }[];
  service_orders: { name: string; marks: ServiceCase[]; ends: ServiceCase }[];
  names: { raw: string | null; clean: string | null }[];
};

const hold = (c: HoldCase): HoldFact => ({
  held: c.held,
  held_for: c.held_for ?? null,
  name: c.name ?? null,
  changed_at: c.at,
  by: c.by,
});
const service = (c: ServiceCase): ServiceFact => ({
  out_of_service: c.out,
  changed_at: c.at,
  by: c.by,
});

function settle<T, C>(marks: C[], make: (c: C) => T, stands: (h: T | null, i: T) => boolean) {
  let standing: T | null = null;
  for (const mark of marks) {
    const fact = make(mark);
    if (stands(standing, fact)) standing = fact;
  }
  return standing;
}

describe('the hold that stands (shared vectors)', () => {
  for (const c of vectors.hold_stands) {
    it(c.name, () => {
      expect(holdStands(c.held === null ? null : hold(c.held), hold(c.incoming))).toBe(c.stands);
    });
  }
  for (const c of vectors.hold_orders) {
    it(`ends the same in any order: ${c.name}`, () => {
      const orders = [c.marks, [...c.marks].reverse()];
      for (const marks of orders) {
        expect(settle(marks, hold, holdStands)).toEqual(hold(c.ends));
      }
    });
  }
});

describe('the service mark that stands (shared vectors)', () => {
  for (const c of vectors.service_stands) {
    it(c.name, () => {
      expect(serviceStands(c.held === null ? null : service(c.held), service(c.incoming))).toBe(
        c.stands,
      );
    });
  }
  for (const c of vectors.service_orders) {
    it(`ends the same in any order: ${c.name}`, () => {
      for (const marks of [c.marks, [...c.marks].reverse()]) {
        expect(settle(marks, service, serviceStands)).toEqual(service(c.ends));
      }
    });
  }
});

describe('the name as stored (shared vectors)', () => {
  for (const c of vectors.names) {
    it(`${JSON.stringify(c.raw)} is ${JSON.stringify(c.clean)}`, () => {
      expect(cleanName(c.raw)).toBe(c.clean);
    });
  }
});
