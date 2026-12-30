import type { ApiClient } from '@tamal/api-client';

/**
 * #1967: the names of the staff, by id, for "Agotado por Beto". Reading them needs
 * `staff.manage`; an account that lacks it simply gets no names (the line says "Agotado · 14:32").
 */
export async function readStaffNames(api: ApiClient): Promise<Map<string, string>> {
  try {
    const staff = await api.listAll('listStaff');
    return new Map(staff.map((s) => [s.id, s.display_name]));
  } catch {
    return new Map();
  }
}
