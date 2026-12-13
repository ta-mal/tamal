import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { MenuEditor } from './MenuEditor';

/**
 * The admin family (menu, staff, devices, settings). On the manager's side, devices and
 * settings open the screens that already exist (`manager/ManagerApp.tsx`), not this one.
 * Built here so far: the menu's dishes (#158); the other sections still say they are coming.
 */
export default function AdminModule(props: ModuleScreenProps) {
  const { api, moduleId } = props;
  const built =
    moduleId === 'catalog' && api !== undefined ? { menu: <MenuEditor api={api} /> } : {};
  return <ModulePlaceholder {...props} built={built} />;
}
