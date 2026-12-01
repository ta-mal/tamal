import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * The restaurant's settings and its locations.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function SettingsModule() {
  return <ModulePlaceholder module={moduleById('settings')} />;
}
