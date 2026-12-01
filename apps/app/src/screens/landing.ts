import type { Permission } from '@tamal/api-client';
import { useLocation } from 'react-router';
import { paths } from '../app/paths';
import { destinationsFor, homePath } from '../modules/access';

/**
 * Where to go after signing in: where they were headed when the frame sent them to the
 * sign-in, if the person who came in may see it; otherwise that person's own first screen.
 *
 * `keepPlace: false` ignores where the frame came from: after a lock, only the same person
 * goes back to the screen they left. Someone else starts at their own home.
 */
export function useLanding(): (
  permissions: readonly Permission[],
  options?: { keepPlace?: boolean },
) => string {
  const { state } = useLocation() as { state: { from?: unknown } | null };
  const from = typeof state?.from === 'string' ? state.from : null;
  return (permissions, options) => {
    const home = homePath(permissions) ?? paths.home;
    if (from === null || options?.keepPlace === false) return home;
    const allowed = destinationsFor(permissions).some(
      ({ path }) => from === path || from.startsWith(`${path}/`),
    );
    return allowed ? from : home;
  };
}
