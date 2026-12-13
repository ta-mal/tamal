import type { ConnectionStatus } from '../connectivity/connectivity';

/** What a tablet says when its person has no place to show. */
export type EmptyState = 'waiting' | 'failed' | 'noRole' | 'none';

/**
 * Picks the text by what is true, not by guess:
 * - the server answered with no places: the role has none (`noRole`);
 * - no answer and no connection: the places come with the connection (`waiting`);
 * - no answer although the connection is fine (`GET /v1/me` said 403 or 500): `failed`;
 * - no answer yet, online: nothing to say until it lands (`none`).
 */
export function emptyStateFor(facts: {
  answered: boolean;
  failed: boolean;
  status: ConnectionStatus;
}): EmptyState {
  if (facts.answered) return 'noRole';
  if (facts.status !== 'online') return 'waiting';
  return facts.failed ? 'failed' : 'none';
}
