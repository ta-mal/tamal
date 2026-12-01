import type {
  LocationRef,
  Me,
  Permission,
  PosStaff,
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
  /**
   * Set when the person entered with a PIN on a paired device (#141). Then `id` is their
   * staff id, the session locks by itself when the device is left alone, and it has no
   * `userAuth` token: only what the device token may call works (`/v1/pos/*`).
   */
  via?: 'pin';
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
 * A person who entered with their PIN, as the shell sees them. `id` is the staff id, which is
 * what every fact they write carries (`by`). The device belongs to one location.
 *
 * The snapshot does not say which restaurant (tenant) the location belongs to, so the tenant
 * of a PIN session is empty until the contract carries it (08-pairing-and-login.md, gaps).
 * What shows "restaurant · location" shows the location alone.
 */
export function userFromStaff(staff: PosStaff, location: LocationRef): SessionUser {
  return {
    id: staff.id,
    name: staff.display_name,
    role: staff.role,
    permissions: staff.permissions,
    tenant: { id: '', name: '' },
    locations: [location],
    location,
    via: 'pin',
  };
}

/**
 * How people get in. The shell only knows this interface; the screen that asks for
 * credentials belongs to each implementation.
 *
 * There are two, put together by `appAuth.ts`: `pin/pinAuth.ts` (a staff PIN on a paired
 * device, #141) and, TEMPORARY, `demoAuth.ts` (choose a demo role of the mock API), which
 * stands where the account login of #140 will be.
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
