import { createContext, useContext } from 'react';

/**
 * Who is selling and on which tablet: what every fact of an order records (contract 5.3).
 * Provided by the home screen once a person has typed their PIN on a paired tablet; absent in
 * the manager's browser, which holds no local database.
 */
export interface PosContextValue {
  /** The person at the screen (the PIN session's staff member). */
  staffId: string;
  /** This tablet: the `device_id` of every order, line and event it writes. */
  deviceId: string;
  /** The tablet's folio prefix (`A` gives folios like `A-0001`). */
  folioPrefix: string;
}

export const PosContext = createContext<PosContextValue | null>(null);

export function usePosContext(): PosContextValue | null {
  return useContext(PosContext);
}
