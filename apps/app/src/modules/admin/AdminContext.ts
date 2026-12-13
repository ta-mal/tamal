import { createContext, useContext } from 'react';
import type { ApiClient, LocationRef } from '@tamal/api-client';

/**
 * What the admin screens need from the manager's side: the API client for the signed-in
 * account, the places that account may set up, and what to do when its sign-in ends. Absent on
 * a tablet, where the admin family still shows its placeholder.
 */
export interface AdminContextValue {
  api: ApiClient;
  locations: readonly LocationRef[];
  /** The account's sign-in ended (`401`). */
  onExpired: () => void;
}

export const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin(): AdminContextValue | null {
  return useContext(AdminContext);
}
