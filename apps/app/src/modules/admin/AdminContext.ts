import { createContext, useContext } from 'react';
import type { ApiClient, LocationRef, Role } from '@tamal/api-client';

/**
 * What the admin screens need from the manager's side: the API client for the signed-in
 * account, the places that account may set up, its role and POS person, and what to do when its
 * sign-in ends. Absent on a tablet, where the admin family still shows its placeholder.
 */
export interface AdminContextValue {
  api: ApiClient;
  locations: readonly LocationRef[];
  /** False when the account is limited to the locations it sees (`Me.all_locations`). */
  allLocations: boolean;
  /** The account's role (`Me.role`): which roles the staff screen offers (`staff.ts`). */
  role: Role;
  /** The business's name (`Me.tenant.name`), for a text that leaves the app. */
  tenantName: string;
  /** The account's own POS person (`Me.staff_id`), if it has one. */
  staffId: string | null;
  /** The account's sign-in ended (`401`). */
  onExpired: () => void;
}

export const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin(): AdminContextValue | null {
  return useContext(AdminContext);
}
