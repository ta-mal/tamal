import type { Permission } from '@tamal/api-client';
import { useSyncExternalStore } from 'react';
import { useServices } from '../app/services';
import type { SessionState } from './session';
import type { SessionUser } from './types';

export function useSessionState(): SessionState {
  const { session } = useServices();
  return useSyncExternalStore(session.subscribe, session.getState);
}

/**
 * The person using the app. Only for screens inside the frame, which never renders without
 * one: anywhere else, read `useSessionState()` and handle the other two states.
 */
export function useUser(): SessionUser {
  const state = useSessionState();
  if (state.status !== 'signedIn') throw new Error('useUser needs a signed-in session.');
  return state.user;
}

/** What the person may do. Pass it to `canCall` or `hasPermission` to hide a button. */
export function usePermissions(): readonly Permission[] {
  return useUser().permissions;
}
