import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * The POS: the floor, orders, payment and the cash shift. #164 builds the first screen (the floor).
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function PosModule() {
  return <ModulePlaceholder module={moduleById('pos')} />;
}
