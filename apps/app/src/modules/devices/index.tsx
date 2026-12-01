import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * Paired devices (#141 un-pairs from here) and this device's printers (#167).
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function DevicesModule() {
  return <ModulePlaceholder module={moduleById('devices')} />;
}
