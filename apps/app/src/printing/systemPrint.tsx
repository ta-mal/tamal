import type { PrinterProfile, Ticket } from '@tamal/escpos';
import { useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { TicketPreview } from './TicketPreview';

/**
 * Printing a ticket with the system's own print dialog: the honest fallback where the app
 * cannot reach a printer (a browser), and a way to print on any printer installed on the
 * computer from the installed app too.
 *
 * The ticket on paper is the on-screen preview, so it is the same layout the thermal printer
 * would get. What it cannot do: cut, open the drawer, ring, or say whether paper came out.
 * The app therefore never marks such a job as printed by itself: it asks the person.
 */

interface SystemPrintJob {
  ticket: Ticket;
  profile: Pick<PrinterProfile, 'columns' | 'codePage'>;
  /** Called once the dialog is gone, whether the person printed or cancelled. */
  onClosed?: () => void;
}

let current: SystemPrintJob | null = null;
const listeners = new Set<() => void>();

function set(next: SystemPrintJob | null): void {
  current = next;
  for (const listener of listeners) listener();
}

/** Opens the system's print dialog with this ticket. */
export function printWithSystemDialog(job: SystemPrintJob): void {
  set(job);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Holds the ticket being printed, outside the app's own element, where the print stylesheet
 * shows it and hides everything else (ticket-preview.css). Rendered once, by the frame.
 */
export function SystemPrintHost() {
  const job = useSyncExternalStore(subscribe, () => current);

  useEffect(() => {
    if (job === null) return;
    const done = () => {
      set(null);
      job.onClosed?.();
    };
    window.addEventListener('afterprint', done, { once: true });
    // The ticket is in the page now: ask the system to print it.
    window.print();
    return () => {
      window.removeEventListener('afterprint', done);
    };
  }, [job]);

  if (job === null) return null;
  return createPortal(
    <div className="print-root">
      <TicketPreview ticket={job.ticket} profile={job.profile} />
    </div>,
    document.body,
  );
}
