import type { Role } from '@tamal/api-client';
import type { DevicePairing } from '../pairing/pairing';
import type { PinAuth, PinSignIn } from '../pin/pinAuth';
import type { DemoAuthProvider } from './demoAuth';
import type { AuthProvider, SessionUser } from './types';

/**
 * The app's one `AuthProvider`: the two ways in, behind the interface the shell knows.
 *
 * - **A PIN on a paired device** (`pin/pinAuth.ts`): the POS. Its sessions are never
 *   restored: a paired device always opens locked.
 * - **An account**, which today is TEMPORARY the demo role of the mock API (`demoAuth.ts`,
 *   also what the tests and `VITE_DEMO_ROLE` use) and becomes the login of #140.
 *
 * The tokens do not depend on who is at the screen in the same way:
 * - `deviceAuth` is the pairing's, session or not: the device syncs while it is locked.
 * - `userAuth` is the account's. A person who entered with a PIN has none.
 */
export interface AppAuth extends AuthProvider {
  /** TEMPORARY: the demo roles, for the demo sign-in screen. */
  readonly roles: readonly Role[];
  /** TEMPORARY: enters as a demo role of the mock API. */
  signInAs: (role: Role) => Promise<SessionUser>;
  /** The PIN login. `signIn` here also makes it the way the current session got in. */
  readonly pin: PinAuth;
}

export interface AppAuthOptions {
  demo: DemoAuthProvider;
  pin: PinAuth;
  pairing: Pick<DevicePairing, 'getState' | 'start' | 'token'>;
}

export function createAppAuth({ demo, pin, pairing }: AppAuthOptions): AppAuth {
  /** How the person at the screen got in. Null: nobody is. */
  let via: 'pin' | 'account' | null = null;

  const signIn = async (staffId: string, digits: Uint8Array<ArrayBuffer>): Promise<PinSignIn> => {
    const result = await pin.signIn(staffId, digits);
    if (result.ok) {
      // An account session on this device, if there was one, ends here.
      if (via === 'account') await demo.signOut().catch(() => undefined);
      via = 'pin';
    }
    return result;
  };

  return {
    roles: demo.roles,
    pin: { ...pin, signIn },

    async signInAs(role) {
      const user = await demo.signInAs(role);
      if (via === 'pin') await pin.signOut();
      via = 'account';
      return user;
    },

    async restore() {
      await pairing.start();
      // A device that holds a credential is a POS: it opens locked, whoever used it last.
      // So does one whose protected store could not be read: it may hold one.
      if (pairing.getState().status !== 'unpaired') return null;
      const user = await demo.restore();
      via = user === null ? null : 'account';
      return user;
    },

    async refresh() {
      if (via === null) return null;
      const from = via;
      const user = await (from === 'pin' ? pin.refresh() : demo.refresh());
      if (user === null && via === from) via = null;
      return user;
    },

    getToken(scheme) {
      if (scheme === 'deviceAuth') return pairing.token();
      // The account's token, also while it is signing in. Never for a PIN session.
      return via === 'pin' ? null : demo.getToken(scheme);
    },

    async signOut() {
      const from = via;
      via = null;
      if (from === 'pin') await pin.signOut();
      else await demo.signOut();
    },
  };
}
