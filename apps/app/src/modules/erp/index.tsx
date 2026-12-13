import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';

/** The business family (reports, inventory, purchasing, costs, finance, alerts). */
export default function ErpModule(props: ModuleScreenProps) {
  return <ModulePlaceholder {...props} />;
}
