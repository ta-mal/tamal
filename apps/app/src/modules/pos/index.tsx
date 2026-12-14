import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { useSyncState } from '../../local/store';
import { FloorScreen } from './floor/FloorScreen';
import { LocalMenu } from './LocalMenu';

/** The POS family (tables, cash), downloaded the first time one of its places opens. */
// TODO: #165 the order screen replaces LocalMenu and opens orders from the floor.
export default function PosModule(props: ModuleScreenProps) {
  const floor = props.sections.some((s) => s.id === 'floor');
  // Only a paired tablet holds a local database; the manager's browser has none.
  const paired = useSyncState().active;
  return (
    <>
      <ModulePlaceholder {...props} built={floor && paired ? { floor: <FloorScreen /> } : {}} />
      {floor && <LocalMenu />}
    </>
  );
}
