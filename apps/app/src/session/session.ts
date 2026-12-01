import type { AuthProvider, SessionUser } from './types';

/**
 * The session: who is using the app right now, for the whole app.
 *
 * It is a small store outside React, so the code that is not a component (the sync loop of
 * #142, the API client) can read it too. Components use the hooks in `useSession.ts`.
 */

export type SessionState =
  /** The app just opened and is reading what the device remembers. */
  { status: 'restoring' } | { status: 'signedOut' } | { status: 'signedIn'; user: SessionUser };

// Function-typed properties, here and in the other stores: they do not use `this`, so a
// component can hand `session.subscribe` straight to `useSyncExternalStore`.
export interface Session {
  getState: () => SessionState;
  subscribe: (listener: () => void) => () => void;
  /** Reads the saved session. Safe to call more than once: it only runs the first time. */
  start: () => Promise<void>;
  /** Called by a sign-in screen once its `AuthProvider` has let someone in. */
  adopt: (user: SessionUser) => void;
  /**
   * Asks the server again, quietly. Answers 'ended' when the session is over (the person is
   * signed out), 'kept' otherwise, including when the server could not be reached: a person
   * who is offline keeps working with what the device knows.
   */
  refresh: () => Promise<'kept' | 'ended'>;
  signOut: () => Promise<void>;
}

export function createSession(auth: AuthProvider): Session {
  let state: SessionState = { status: 'restoring' };
  let starting: Promise<void> | undefined;
  const listeners = new Set<() => void>();

  function set(next: SessionState): void {
    state = next;
    for (const listener of listeners) listener();
  }

  /** The state now. After an `await` it may not be what it was before it. */
  const now = (): SessionState => state;

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    start() {
      starting ??= auth.restore().then(
        (user) => {
          // Someone may have signed in while the device was still being read: they win.
          if (state.status !== 'restoring') return;
          set(user === null ? { status: 'signedOut' } : { status: 'signedIn', user });
        },
        () => {
          if (state.status === 'restoring') set({ status: 'signedOut' });
        },
      );
      return starting;
    },

    adopt(user) {
      set({ status: 'signedIn', user });
    },

    async refresh() {
      if (state.status !== 'signedIn') return 'kept';
      let user: SessionUser | null;
      try {
        user = await auth.refresh();
      } catch {
        return 'kept';
      }
      // The answer is stale if the person signed out, or someone else in, while it travelled.
      const after = now();
      if (after.status !== 'signedIn') return 'kept';
      if (user === null) {
        set({ status: 'signedOut' });
        return 'ended';
      }
      if (user.id === after.user.id) set({ status: 'signedIn', user });
      return 'kept';
    },

    async signOut() {
      set({ status: 'signedOut' });
      await auth.signOut();
    },
  };
}
