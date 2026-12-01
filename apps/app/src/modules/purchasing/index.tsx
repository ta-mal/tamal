import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * Purchases (by hand, from a CFDI or from a photo), suppliers and what to reorder.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function PurchasingModule() {
  return <ModulePlaceholder module={moduleById('purchasing')} />;
}
