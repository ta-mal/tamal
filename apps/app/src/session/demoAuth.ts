import { isApiError, type Me, type Role, ROLES } from '@tamal/api-client';
import type { KeyValueStore, SecretStore } from '../platform';
import { type AuthProvider, type SessionUser, userFromMe } from './types';

/**
 * TEMPORARY: get in by choosing a demo role of the mock API.
 *
 * The mock answers `GET /v1/me` as the role named in the token (`Bearer mock-<role>`), so
 * this is enough to see the app as an owner, a waiter or a cook. It is not a login: #140
 * (accounts) and #141 (PIN on a paired device) replace this file and the screen that uses
 * it, behind the same `AuthProvider`.
 */

export interface DemoAuthProvider extends AuthProvider {
  /** The roles of the contract, in its order. */
  readonly roles: readonly Role[];
  /** Asks the API who that role is and remembers the choice on this device. */
  signInAs(role: Role): Promise<SessionUser>;
}

export interface DemoAuthOptions {
  /** Where the chosen role is kept. The interface real tokens will use. */
  secrets: SecretStore;
  /** Where the last answer of `/v1/me` is kept, so the app opens with no network. */
  prefs: KeyValueStore;
  /** `GET /v1/me` with the current token. Given by the caller, which owns the API client. */
  fetchMe: () => Promise<Me>;
  /**
   * A role to enter as when the device remembers nobody, so a build can open straight into
   * the app with no one to tap (`VITE_DEMO_ROLE`: a simulator, a store screenshot).
   */
  startAs?: string | undefined;
}

const ROLE_KEY = 'demoRole';
const ME_KEY = 'demoMe';

function isRole(value: string | null): value is Role {
  return ROLES.some((role) => role === value);
}

/** What `/v1/me` answered last time, or null when it is missing or no longer makes sense. */
function readSavedMe(prefs: KeyValueStore): Me | null {
  const saved = prefs.get(ME_KEY);
  if (saved === null) return null;
  try {
    const me = JSON.parse(saved) as Partial<Me> | null;
    const complete =
      me !== null &&
      typeof me === 'object' &&
      isRole(me.role ?? null) &&
      Array.isArray(me.permissions) &&
      Array.isArray(me.locations) &&
      typeof me.user?.name === 'string' &&
      typeof me.tenant?.name === 'string';
    return complete ? (me as Me) : null;
  } catch {
    return null;
  }
}

export function createDemoAuth({
  secrets,
  prefs,
  fetchMe,
  startAs,
}: DemoAuthOptions): DemoAuthProvider {
  let role: Role | null = null;

  async function forget(): Promise<void> {
    role = null;
    prefs.remove(ME_KEY);
    await secrets.remove(ROLE_KEY);
  }

  async function askServer(): Promise<SessionUser> {
    const me = await fetchMe();
    prefs.set(ME_KEY, JSON.stringify(me));
    return userFromMe(me);
  }

  async function signInAs(chosen: Role): Promise<SessionUser> {
    const before = role;
    role = chosen;
    try {
      const user = await askServer();
      await secrets.set(ROLE_KEY, chosen);
      return user;
    } catch (error) {
      role = before;
      throw error;
    }
  }

  return {
    roles: ROLES,

    getToken: (scheme) => (scheme === 'userAuth' && role !== null ? `mock-${role}` : null),

    signInAs,

    async restore() {
      const saved = await secrets.get(ROLE_KEY);
      if (!isRole(saved)) {
        const start = startAs ?? null;
        return isRole(start) ? signInAs(start).catch(() => null) : null;
      }
      role = saved;
      const me = readSavedMe(prefs);
      if (me?.role === saved) return userFromMe(me);
      // Nothing usable on the device: only the server can say what this role may do.
      try {
        return await askServer();
      } catch {
        role = null;
        return null;
      }
    },

    async refresh() {
      if (role === null) return null;
      try {
        return await askServer();
      } catch (error) {
        if (isApiError(error) && error.code === 'unauthenticated') {
          await forget();
          return null;
        }
        throw error;
      }
    },

    signOut: forget,
  };
}
