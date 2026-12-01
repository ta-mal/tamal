import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * Editing what the POS sells and where: menu, modifiers, floor and stations.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function CatalogModule() {
  return <ModulePlaceholder module={moduleById('catalog')} />;
}
