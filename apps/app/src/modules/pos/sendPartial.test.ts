import { describe, expect, it } from 'vitest';
import { partialUnprinted } from './sendPartial';

describe('what a failed send already saved (#1148)', () => {
  it('lists the stations saved as sent without a ticket', () => {
    const unprinted = [
      { stationId: 's1', stationName: 'Barra', reason: 'paper_out', lineIds: ['l1'] },
    ];
    const failure = Object.assign(new Error('disk full'), { partial: { sent: [], unprinted } });
    expect(partialUnprinted(failure)).toEqual(unprinted);
  });

  it('is empty for any other failure', () => {
    expect(partialUnprinted(new Error('offline'))).toEqual([]);
    expect(partialUnprinted(null)).toEqual([]);
    expect(partialUnprinted('x')).toEqual([]);
  });
});
