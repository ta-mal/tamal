import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { LocalMenu } from './LocalMenu';

/** The POS family (tables, cash), downloaded the first time one of its places opens. */
// TODO: #164 the floor and #165 the order screen replace this placeholder.
export default function PosModule(props: ModuleScreenProps) {
  const floor = props.sections.some((s) => s.id === 'floor');
  return (
    <>
      <ModulePlaceholder {...props} />
      {floor && <LocalMenu />}
    </>
  );
}
