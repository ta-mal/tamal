import { useState } from 'react';
import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { useSyncState } from '../../local/store';
import { FloorScreen } from './floor/FloorScreen';
import { OrderScreen } from './order/OrderScreen';
import type { OrderTarget } from './useOrderActions';

/** The POS family (tables, cash), downloaded the first time one of its places opens. */
export default function PosModule(props: ModuleScreenProps) {
  const floor = props.sections.some((s) => s.id === 'floor');
  // Only a paired tablet holds a local database; the manager's browser has none.
  const paired = useSyncState().active;
  // The order being taken: it replaces the floor until the person goes back to the tables.
  const [ordering, setOrdering] = useState<OrderTarget | null>(null);
  if (floor && paired && ordering !== null) {
    return (
      <OrderScreen
        target={ordering}
        headingLevel={props.headingLevel}
        onLeave={() => {
          setOrdering(null);
        }}
      />
    );
  }
  return (
    <ModulePlaceholder
      {...props}
      built={floor && paired ? { floor: <FloorScreen onOrder={setOrdering} /> } : {}}
    />
  );
}
