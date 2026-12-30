import { type ReactNode, useId } from 'react';
import { useShowBranch } from '../../../shell/branch';
import { SlideTabs } from '../../../ui/SlideTabs';
import { useUrlParam } from '../../../useUrlParam';
import type { AdminContextValue } from '../../admin/AdminContext';
import type { ModuleScreenProps } from '../../types';
import { useDates } from '../useDates';
import { SalesReport } from './SalesReport';
import { SALES_ES as T } from './salesStrings';
import { ShiftList } from './ShiftList';
import '../finance/finance.css';

const parseText = (raw: string): string => raw;

/**
 * Reportes in the back office (#2062, #2063): what was sold and the cortes. The dates and the
 * branch are of both sections and live in the address bar, with the words of Finanzas. Nothing
 * here asks for a route of `finance.read`: a manager opens it and never sees the profit.
 */
export function ReportsHome({
  admin,
  section,
  onSection,
}: { admin: AdminContextValue } & Pick<ModuleScreenProps, 'section' | 'onSection'>) {
  const { locations } = admin;
  const [asked, setPlace] = useUrlParam('sucursal', parseText, '');
  // the reports are of one branch: one nobody chose, or that cannot be seen, is the first
  const place = (locations.find((l) => l.id === asked) ?? locations[0])?.id ?? '';
  useShowBranch(locations.find((l) => l.id === place)?.name);
  const id = useId();
  const view = section === 'shifts' ? 'shifts' : 'sales';
  // last night's corte is there on a Monday morning too
  const dates = useDates(view === 'shifts' ? 'last-7' : 'week');
  const picker: ReactNode = locations.length > 1 && (
    <div className="field finance-pill finance-place">
      <label htmlFor={id} className="sr-only">
        {T.place}
      </label>
      <select
        id={id}
        value={place}
        onChange={(e) => {
          setPlace(e.target.value);
        }}
      >
        {locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  );
  const shared = { admin, place, dates, picker: picker || undefined };
  return (
    <div className="ledger-home">
      <SlideTabs
        look="line"
        label={T.sections.label}
        options={(['sales', 'shifts'] as const).map((value) => ({
          value,
          label: T.sections[value],
        }))}
        value={view}
        onChange={(to) => onSection?.(to)}
      >
        <h2 className="sr-only">{T.sections[view]}</h2>
        {view === 'sales' ? <SalesReport {...shared} /> : <ShiftList {...shared} />}
      </SlideTabs>
    </div>
  );
}
