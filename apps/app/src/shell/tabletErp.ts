import { createContext, useContext } from 'react';
import {
  type ApiClient,
  hasPermission,
  isApiError,
  type LocationRef,
  type Permission,
} from '@tamal/api-client';
import { PinAgain } from '../pin/pinSession';

/**
 * What the business screens that open on a PIN tablet need: the API client of the PIN session,
 * the tablet's one place, and what the server says this session holds. It is not the manager's
 * `AdminContext`: that one opens every admin and cost screen, and a PIN session holds less than
 * its role (no costs, no purchases, no edits). Only the screens built for it read this one.
 * It lives in the shell, not in `modules/erp`: the home screen imports it, and a module's own
 * folder is downloaded only when someone opens that module.
 */
export interface TabletErpValue {
  api: ApiClient;
  /** The place this tablet is paired to: the only one a PIN session reads. */
  location: LocationRef;
  /** `GET /v1/me` for this PIN session; empty until the server answers. */
  permissions: readonly Permission[];
}

export const TabletErpContext = createContext<TabletErpValue | null>(null);

export function useTabletErp(): TabletErpValue | null {
  return useContext(TabletErpContext);
}

/** The stock screen opens for a session that holds `inventory.read`, nothing less. */
export function canOpenStock(held: readonly Permission[]): boolean {
  return hasPermission(held, 'inventory.read');
}

/** Movements carry costs: only a session that holds `costing.read` reads them (never a PIN). */
export function canSeeMovements(held: readonly Permission[]): boolean {
  return hasPermission(held, 'costing.read');
}

/**
 * The same client, for a screen that lives under a PIN session: a call that comes back
 * `session_expired` asks for a new token once and goes again; when the session is over for good
 * (or the PIN is asked for again) the tablet locks with the server's words, and the call still
 * throws so the screen does not show half an answer.
 */
export function sessionApi(
  api: ApiClient,
  tokens: { forget: () => void },
  onLock: (message: string) => void,
): ApiClient {
  const over = (error: unknown): never => {
    if (error instanceof PinAgain) onLock(error.messageEs);
    // Any 401: the sign-in behind this call is gone, and the screen would wait on it for ever.
    else if (isApiError(error) && error.status === 401) onLock(error.messageEs);
    throw error;
  };
  const guard = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (!isApiError(error) || error.code !== 'session_expired') return over(error);
      tokens.forget();
      try {
        return await run();
      } catch (again) {
        return over(again);
      }
    }
  };
  return {
    call: (name, ...args) => guard(() => api.call(name, ...args)),
    listAll: (name, ...args) => guard(() => api.listAll(name, ...args)),
    // TODO: #924 wrap `pages` with the retry and lock when a PIN screen pages; a 401 `device_revoked` should unpair, not lock.
    pages: (name, ...args) => api.pages(name, ...args),
  };
}
