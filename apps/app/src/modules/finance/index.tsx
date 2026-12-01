import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';

/**
 * The owner's summary, the income statement, expenses and payroll.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * Until its screens exist it shows the placeholder. A real screen is a `<Route>` added here.
 */
export default function FinanceModule() {
  return <ModulePlaceholder module={moduleById('finance')} />;
}
