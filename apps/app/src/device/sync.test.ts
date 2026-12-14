import { describe, expect, it } from 'vitest';
import { ApiError } from '@tamal/api-client';
import { unpairedBy } from './sync';

function err(code: ApiError['code'], status: number, operation: ApiError['operation']) {
  return new ApiError({ operation, code, status, message: code, messageEs: code });
}

describe('when a device-token answer means "not paired"', () => {
  it('a manager un-paired it: device_revoked, on any call', () => {
    expect(unpairedBy(err('device_revoked', 401, 'getPosSnapshot'))).toBe('revoked');
    expect(unpairedBy(err('device_revoked', 401, 'startPinSession'))).toBe('revoked');
  });

  it('the server does not know its token: unauthenticated on the snapshot', () => {
    expect(unpairedBy(err('unauthenticated', 401, 'getPosSnapshot'))).toBe('unknown');
  });

  it('or on the pull, which also carries only the device token (#142)', () => {
    expect(unpairedBy(err('unauthenticated', 401, 'pullPosChanges'))).toBe('unknown');
    // A PIN session's call also carries a person's token: its 401 is not about the pairing.
    expect(unpairedBy(err('unauthenticated', 401, 'startPinSession'))).toBeNull();
  });

  it('a 401 that is not the contract’s (a proxy page, say) keeps the pairing', () => {
    expect(unpairedBy(err('bad_response', 401, 'getPosSnapshot'))).toBeNull();
  });

  it('anything else keeps the pairing', () => {
    expect(unpairedBy(err('unavailable', 503, 'getPosSnapshot'))).toBeNull();
    expect(unpairedBy(new Error('offline'))).toBeNull();
  });
});
