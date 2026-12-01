import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * Stock, ingredients and recipes, physical counts, waste and production.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function InventoryModule() {
  return <ModulePlaceholder module={moduleById('inventory')} />;
}
