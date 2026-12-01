import { Route, Routes } from 'react-router';
import { usePermissions } from '../../session/useSession';
import { visibleSections } from '../access';
import { ModulePlaceholder } from '../ModulePlaceholder';
import { moduleById } from '../registry';
import { PairedDevicesScreen } from './paired/PairedDevicesScreen';
import { PrintersScreen } from './printers/PrintersScreen';

/**
 * The restaurant's paired devices (#141: the code that pairs a new one, and un-pairing one
 * that was lost) and this device's printers (#167).
 *
 * This file is the module's entry: the registry loads it when the module is first opened.
 */
export default function DevicesModule() {
  const module = moduleById('devices');
  const sections = visibleSections(module, usePermissions());
  const paired = sections.some((section) => section.id === 'paired');
  const printers = sections.some((section) => section.id === 'printers');
  return (
    <Routes>
      {/* A section this person may not see is answered like an address that does not exist. */}
      {paired && <Route path="vinculados" element={<PairedDevicesScreen />} />}
      {printers && <Route path="impresoras" element={<PrintersScreen />} />}
      <Route path="*" element={<ModulePlaceholder module={module} />} />
    </Routes>
  );
}
