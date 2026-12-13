import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';

/**
 * The admin family (menu, staff, devices, settings). On the manager's side, devices and
 * settings open the screens that already exist (`manager/ManagerApp.tsx`), not this one.
 */
export default function AdminModule(props: ModuleScreenProps) {
  return <ModulePlaceholder {...props} />;
}
