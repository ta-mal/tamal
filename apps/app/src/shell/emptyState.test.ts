import { describe, expect, it } from 'vitest';
import { emptyStateFor } from './emptyState';

describe('emptyStateFor: what a tablet says when its person has no place to show', () => {
  it('waits for the connection when the server has not answered and there is no connection', () => {
    expect(emptyStateFor({ answered: false, failed: false, status: 'offline' })).toBe('waiting');
    expect(emptyStateFor({ answered: false, failed: false, status: 'serverUnreachable' })).toBe(
      'waiting',
    );
  });

  it('says nothing while the first answer is still on its way and the tablet is online', () => {
    expect(emptyStateFor({ answered: false, failed: false, status: 'online' })).toBe('none');
  });

  it('does not tell an online tablet to wait for a connection when the server refused', () => {
    // GET /v1/me answered 403 or 500: the connection is fine, the answer is not.
    expect(emptyStateFor({ answered: false, failed: true, status: 'online' })).toBe('failed');
  });

  it('prefers the connection when the failure was the network itself', () => {
    expect(emptyStateFor({ answered: false, failed: true, status: 'offline' })).toBe('waiting');
  });

  it('says the role has no places once the server answered with none', () => {
    expect(emptyStateFor({ answered: true, failed: false, status: 'online' })).toBe('noRole');
    expect(emptyStateFor({ answered: true, failed: false, status: 'offline' })).toBe('noRole');
  });
});
