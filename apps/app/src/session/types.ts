import type {
  LocationRef,
  Me,
  Permission,
  Role,
  TenantRef,
  TokenProvider,
} from '@tamal/api-client';

/**
 * Who is using the app, in the shape the shell needs, whichever way they got in: an account
 * (#140) or a PIN on a paired device (#141). The navigation is built from `permissions`.
 */
export interface SessionUser {
  id: string;
  name: string;
  role: Role;
  /** What the API says this person may do: `Me.permissions`, or `PosStaff.permissions`. */
  permissions: readonly Permission[];
  tenant: TenantRef;
  /** Every location this person may work at. More than one: #140 asks which. */
  locations: readonly LocationRef[];
  /** Where they are working now. */
  location: LocationRef | null;
}

/** A login as the shell sees it. Until #140 picks a location, the first one is used. */
export function userFromMe(me: Me): SessionUser {
  return {
    id: me.user.id,
    name: me.user.name,
    role: me.role,
    permissions: me.permissions,
    tenant: me.tenant,
    locations: me.locations,
    location: me.locations[0] ?? null,
  };
}

/**
 * How people get in. The shell only knows this interface; the screen that asks for
 * credentials belongs to each implementation.
 *
 * Today there is one, temporary: `demoAuth.ts` (choose a demo role of the mock API).
 * #140 writes the account login (Supabase Auth) and #141 the PIN on a paired device.
 */
export interface AuthProvider {
  /**
   * The person whose session is saved on this device, or null. It must answer with no
   * network, from what the device remembers: a POS opens offline.
   */
  restore(): Promise<SessionUser | null>;
  /**
   * Asks the server who this is now (a role can change). Null when the session has ended;
   * throws the client's `ApiError` when the server cannot be reached.
   */
  refresh(): Promise<SessionUser | null>;
  /** The bearer token for each scheme. Handed to `createApiClient`, asked on every call. */
  getToken: TokenProvider;
  /** Forgets the session on this device. */
  signOut(): Promise<void>;
}
