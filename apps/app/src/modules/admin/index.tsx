import type { ReactNode } from 'react';
import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { type AdminContextValue, useAdmin } from './AdminContext';
import { FloorAdmin } from './FloorAdmin';
import { MenuScreen } from './MenuScreen';
import { StaffAdmin } from './StaffAdmin';
import { StationsAdmin } from './StationsAdmin';

/** The screens that exist, by module and section. The rest still show their placeholder. */
function builtScreens(
  moduleId: ModuleScreenProps['moduleId'],
  admin: AdminContextValue,
): Record<string, ReactNode> {
  if (moduleId === 'catalog') {
    return { menu: <MenuScreen api={admin.api} onExpired={admin.onExpired} /> };
  }
  if (moduleId === 'floor') return { areas: <FloorAdmin admin={admin} /> };
  if (moduleId === 'stations') return { list: <StationsAdmin admin={admin} /> };
  if (moduleId === 'staff') {
    return { people: <StaffAdmin admin={admin} /> };
  }
  return {};
}

/**
 * The admin family (menu, staff, devices, settings). On the manager's side, devices and
 * settings open the screens that already exist (`manager/ManagerApp.tsx`); the menu's dishes
 * (#158), the floor, the stations and the team open here, given the signed-in account through
 * `AdminContext`. On a tablet there is no account: every section shows its placeholder.
 */
export default function AdminModule(props: ModuleScreenProps) {
  const admin = useAdmin();
  return (
    <ModulePlaceholder
      {...props}
      glass
      built={admin === null ? {} : builtScreens(props.moduleId, admin)}
      untitled={admin === null ? [] : ['people']}
    />
  );
}
