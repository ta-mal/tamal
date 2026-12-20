import { describe, expect, it } from 'vitest';
import { partialSend } from './sendPartial';

describe('what a failed send already did (#1148)', () => {
  it('lists the stations sent, failed and saved as sent without a ticket', () => {
    const unprinted = [
      { stationId: 's1', stationName: 'Barra', reason: 'paper_out', lineIds: ['l1'] },
    ];
    const failed = [{ stationId: 's2', stationName: 'Cocina', reason: 'timeout', lineIds: ['l2'] }];
    const failure = Object.assign(new Error('disk full'), {
      partial: { sent: [{ stationName: 'Postres', lines: 1 }], failed, unprinted },
    });
    expect(partialSend(failure)).toEqual({ sent: ['Postres'], failed, unprinted });
  });

  it('is empty for any other failure', () => {
    const none = { sent: [], failed: [], unprinted: [] };
    expect(partialSend(new Error('offline'))).toEqual(none);
    expect(partialSend(null)).toEqual(none);
    expect(partialSend('x')).toEqual(none);
  });
});
