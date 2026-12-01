import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * The people of the restaurant, their roles and their PINs.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function StaffModule() {
  return <ModulePlaceholder module={moduleById('staff')} />;
}
