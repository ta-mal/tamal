import { getApiBaseUrl } from './config';

/**
 * The few fields of the contract this proof reads, typed by hand.
 * Ticket #123 replaces this file's types with the ones generated from the OpenAPI file.
 */

export interface Me {
  user: { id: string; name: string };
  tenant: { id: string; name: string };
  role: string;
  permissions: string[];
  locations: { id: string; name: string }[];
}

export interface MenuCategory {
  id: string;
  name: string;
  sort_order: number;
}

export interface MenuItem {
  id: string;
  name: string;
  short_name: string | null;
  category_id: string | null;
  /** Integer centavos, IVA included. */
  price: number;
  station_id: string | null;
  sort_order: number;
  is_active: boolean;
  is_available: boolean;
}

export interface Station {
  id: string;
  name: string;
  kind: string;
}

export interface PosSnapshot {
  cursor: string;
  generated_at: string;
  location: { id: string; name: string; timezone: string };
  menu_categories: MenuCategory[];
  menu_items: MenuItem[];
  stations: Station[];
}

const TIMEOUT_MS = 8000;

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    headers: { Accept: 'application/json', 'X-Tamal-App-Version': '0.1.0' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);
  return (await response.json()) as T;
}

export function fetchMe(): Promise<Me> {
  return get<Me>('/v1/me');
}

export function fetchSnapshot(locationId: string): Promise<PosSnapshot> {
  return get<PosSnapshot>(`/v1/pos/snapshot?location_id=${encodeURIComponent(locationId)}`);
}
