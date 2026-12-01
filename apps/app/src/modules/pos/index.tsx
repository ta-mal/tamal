import { Route, Routes } from 'react-router';
import { usePermissions } from '../../session/useSession';
import { visibleSections } from '../access';
import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';
import { FloorScreen } from './floor/FloorScreen';
import { OrderScreen } from './order/OrderScreen';
import { ORDER_ROUTE } from './paths';

/**
 * The POS: the floor, orders, payment and the cash shift.
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * "Mesas" is the floor (#164) and, under it, each order (#165). "Caja" shows the placeholder
 * until its screens exist.
 */
export default function PosModule() {
  const module = moduleById('pos');
  const sections = visibleSections(module, usePermissions());
  const floor = sections.find((section) => section.id === 'floor');
  return (
    <Routes>
      {/* A section this person may not see is answered like an address that does not exist. */}
      {floor !== undefined && (
        <>
          <Route path={floor.path} element={<FloorScreen />} />
          <Route path={`${floor.path}/${ORDER_ROUTE}`} element={<OrderScreen />} />
        </>
      )}
      <Route path="*" element={<ModulePlaceholder module={module} />} />
    </Routes>
  );
}
