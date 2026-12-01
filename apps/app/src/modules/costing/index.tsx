import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * What each dish costs and earns, and how ingredient prices moved.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function CostingModule() {
  return <ModulePlaceholder module={moduleById('costing')} />;
}
