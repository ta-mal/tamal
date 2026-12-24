import { useEffect, useState } from 'react';
import { businessDate } from '../../../local/orderDocs';

// shortcut: one zone and the default 05:00 cutoff for every branch (LocationRef carries neither);
// upgrade when it does, so each branch's own business day decides.
export const ZONE = 'America/Mexico_City';
const CUTOFF = '05:00';
/** The business date of an instant. */
export const businessDay = (instant: string): string => businessDate(instant, ZONE, CUTOFF);
const today = () => businessDay(new Date().toISOString());

/** The business date now, re-read every minute so ranges move when the day changes. */
export function useBusinessDate(): string {
  const [date, setDate] = useState(today);
  useEffect(() => {
    const id = setInterval(() => {
      setDate(today());
    }, 60_000);
    return () => {
      clearInterval(id);
    };
  }, []);
  return date;
}
