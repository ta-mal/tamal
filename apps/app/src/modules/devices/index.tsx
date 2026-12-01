import { Route, Routes } from 'react-router';
import { usePermissions } from '../../session/useSession';
import { visibleSections } from '../access';
import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';
import { PrintersScreen } from './printers/PrintersScreen';

/**
 * Paired devices (#141 un-pairs from here) and this device's printers (#167).
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 * "Impresoras" is a real screen; "Dispositivos vinculados" shows the placeholder until #141.
 */
export default function DevicesModule() {
  const module = moduleById('devices');
  const sections = visibleSections(module, usePermissions());
  const printers = sections.some((section) => section.id === 'printers');
  return (
    <Routes>
      {/* A section this person may not see is answered like an address that does not exist. */}
      {printers && <Route path="impresoras" element={<PrintersScreen />} />}
      <Route path="*" element={<ModulePlaceholder module={module} />} />
    </Routes>
  );
}
