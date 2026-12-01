import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * Sales reports, orders with their trail, and cash shift reports.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function ReportsModule() {
  return <ModulePlaceholder module={moduleById('reports')} />;
}
