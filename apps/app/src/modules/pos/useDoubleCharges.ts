import { useEffect, useMemo, useState } from 'react';
import { useClosedChecks } from '../../local/orderStore';
import { staffNamesOf } from '../../local/shiftStore';
import { localDb } from '../../local/store';
import { type DoubleChargeRow, doubleChargeRows } from './doubleChargeView';

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * TM-2151: the checks charged twice among the bills closed on this location in the last 12 hours
 * (the window of "Cuentas cerradas"), read again whenever a sync changes them, and the names of
 * the people this tablet holds.
 */
export function useDoubleCharges(): {
  rows: DoubleChargeRow[];
  names: ReadonlyMap<string, string>;
} {
  const closed = useClosedChecks();
  const rows = useMemo(() => doubleChargeRows(closed), [closed]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(NO_NAMES);
  const any = rows.length > 0;
  useEffect(() => {
    if (!any) return undefined;
    let stopped = false;
    void localDb()
      .then(staffNamesOf)
      .then(
        (found) => {
          if (!stopped) setNames(found);
        },
        () => undefined, // no names: the lines say "otra persona"
      );
    return () => {
      stopped = true;
    };
  }, [any, closed]);
  return { rows, names };
}
