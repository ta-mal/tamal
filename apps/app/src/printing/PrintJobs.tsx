import { previewProfile, resolveProfile } from '@tamal/escpos';
import { useState, useSyncExternalStore } from 'react';
import { useServices } from '../app/services';
import { es, formatTime } from '../strings';
import { Button } from '../ui/Button';
import { SelectBox } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { EmptyState } from '../ui/States';
import type { PrinterConfig } from './config';
import { isDone, needsAttention, type PrintJob } from './queue';
import { printWithSystemDialog, SystemPrintHost } from './systemPrint';
import { TicketPreview } from './TicketPreview';
import { usePrinterConfig, usePrinting, usePrintJobs } from './usePrinting';
import './print-jobs.css';

/**
 * What a person sees of the print queue, wherever they are in the app:
 *
 * - a bar above the screen while a ticket did not print (it does not go away by itself);
 * - the "Impresiones" sheet, with every job, why it did not print and what can be done:
 *   retry, send it to another printer, reprint as a copy, confirm it did come out, discard;
 * - the ticket itself on the screen, so a cook can be told what it says even with no printer.
 *
 * It is in the frame, not in a screen: a waiter who cannot open "Dispositivos" still has to
 * know that the kitchen did not get the order.
 */

const TONE: Readonly<Record<PrintJob['state'], 'ok' | 'danger' | 'pending' | 'neutral'>> = {
  queued: 'neutral',
  printing: 'neutral',
  retrying: 'pending',
  printed: 'ok',
  sent: 'ok',
  failed: 'danger',
  uncertain: 'danger',
  cancelled: 'neutral',
};

function profileOf(job: PrintJob, printers: readonly PrinterConfig[]) {
  const printer = printers.find((each) => each.id === job.printerId);
  return printer === undefined ? previewProfile(80) : resolveProfile(printer.settings);
}

function Reroute({
  job,
  printers,
  onSend,
}: {
  job: PrintJob;
  printers: readonly PrinterConfig[];
  onSend: (printerId: string) => void;
}) {
  const others = printers.filter((printer) => printer.id !== job.printerId);
  const [chosen, setChosen] = useState('');
  const [first] = others;
  if (first === undefined) return null;
  if (others.length === 1) {
    return (
      <Button
        onClick={() => {
          onSend(first.id);
        }}
      >
        {es.printing.actions.sendTo(first.name)}
      </Button>
    );
  }
  const target = others.some((printer) => printer.id === chosen) ? chosen : first.id;
  return (
    <span className="job-reroute">
      <SelectBox>
        <select
          className="form-input form-select"
          aria-label={es.printing.actions.otherPrinter}
          value={target}
          onChange={(event) => {
            setChosen(event.target.value);
          }}
        >
          {others.map((printer) => (
            <option key={printer.id} value={printer.id}>
              {printer.name}
            </option>
          ))}
        </select>
      </SelectBox>
      <Button
        onClick={() => {
          onSend(target);
        }}
      >
        {es.printing.actions.send}
      </Button>
    </span>
  );
}

function JobCard({ job }: { job: PrintJob }) {
  const { queue } = usePrinting();
  const { platform } = useServices();
  const { printers } = usePrinterConfig();
  const [shown, setShown] = useState(false);
  /** The system's print dialog just closed: nobody but the person knows whether it printed. */
  const [asking, setAsking] = useState(false);
  const profile = profileOf(job, printers);
  const inBrowser = job.cause === 'unavailable';
  const hasPaper = job.ticket.blocks.length > 0;

  const cause = job.cause === null ? null : es.printing.causes[job.cause];
  const networkTrouble = job.cause === 'timeout' || job.cause === 'unreachable';
  const detail = [
    cause,
    job.state === 'uncertain' ? es.printing.uncertainHint : null,
    job.state === 'sent' ? es.printing.sentNote : null,
    job.paperLow ? es.printing.paperLow : null,
    platform.kind === 'ios' && networkTrouble ? es.printing.iosHint : null,
  ].filter((part) => part !== null);

  return (
    <li className="job" data-state={job.state}>
      <div className="job-head">
        <span className={`job-icon job-icon-${TONE[job.state]}`}>
          <Icon name={isDone(job) ? 'check' : needsAttention(job) ? 'alert' : 'printer'} />
        </span>
        <div className="job-text">
          <b>{job.ticket.title}</b>
          <small>
            {[
              es.printing.jobPrinter(job.printerName),
              formatTime(job.createdAt),
              job.copyOf === null ? null : es.printing.copyNote,
            ]
              .filter((part) => part !== null)
              .join(' · ')}
          </small>
        </div>
        <span className={`status-pill status-pill-${TONE[job.state]}`}>
          {es.printing.states[job.state]}
        </span>
      </div>

      {detail.length > 0 && <p className="job-detail">{detail.join(' ')}</p>}

      {asking && (
        <div className="job-ask" role="group" aria-label={es.printing.systemAsk}>
          <b>{es.printing.systemAsk}</b>
          <Button
            variant="primary"
            onClick={() => {
              queue.confirm(job.id);
              setAsking(false);
            }}
          >
            {es.printing.systemYes}
          </Button>
          <Button
            onClick={() => {
              setAsking(false);
            }}
          >
            {es.printing.systemNo}
          </Button>
        </div>
      )}

      <div className="job-actions">
        {job.state === 'failed' && !inBrowser && (
          <>
            <Button
              variant="primary"
              onClick={() => {
                queue.retry(job.id);
              }}
            >
              {es.printing.actions.retry}
            </Button>
            <Reroute
              job={job}
              printers={printers}
              onSend={(printerId) => {
                queue.retry(job.id, printerId);
              }}
            />
          </>
        )}
        {job.state === 'failed' && inBrowser && hasPaper && (
          <Button
            variant="primary"
            icon="printer"
            onClick={() => {
              printWithSystemDialog({
                ticket: job.ticket,
                profile,
                onClosed: () => {
                  setAsking(true);
                },
              });
            }}
          >
            {es.printing.actions.system}
          </Button>
        )}
        {job.state === 'uncertain' && (
          <>
            <Button
              variant="primary"
              onClick={() => {
                queue.confirm(job.id);
              }}
            >
              {es.printing.actions.confirm}
            </Button>
            {hasPaper && (
              <>
                <Button
                  onClick={() => {
                    queue.reprint(job.id);
                  }}
                >
                  {es.printing.actions.reprint}
                </Button>
                <Reroute
                  job={job}
                  printers={printers}
                  onSend={(printerId) => {
                    queue.reprint(job.id, printerId);
                  }}
                />
              </>
            )}
          </>
        )}
        {(isDone(job) || job.state === 'cancelled') && hasPaper && !inBrowser && (
          <Button
            onClick={() => {
              queue.reprint(job.id);
            }}
          >
            {es.printing.actions.reprint}
          </Button>
        )}
        {hasPaper && (
          <Button
            variant="quiet"
            aria-expanded={shown}
            onClick={() => {
              setShown(!shown);
            }}
          >
            {shown ? es.printing.actions.hide : es.printing.actions.show}
          </Button>
        )}
        {(needsAttention(job) || job.state === 'queued' || job.state === 'retrying') && (
          <Button
            variant="quiet"
            onClick={() => {
              queue.cancel(job.id);
            }}
          >
            {es.printing.actions.cancel}
          </Button>
        )}
      </div>

      {shown && (
        <div className="job-preview">
          <TicketPreview ticket={job.ticket} profile={profile} />
        </div>
      )}
    </li>
  );
}

function Group({ title, jobs }: { title: string; jobs: readonly PrintJob[] }) {
  if (jobs.length === 0) return null;
  return (
    <section className="job-group" aria-label={title}>
      <h3>{title}</h3>
      <ul className="job-list">
        {jobs.map((job) => (
          <JobCard key={job.id} job={job} />
        ))}
      </ul>
    </section>
  );
}

/** How many finished jobs the sheet lists. The queue keeps a few more. */
const RECENT = 12;

function PrintJobsSheet() {
  const { queue, panel } = usePrinting();
  const jobs = usePrintJobs();
  const open = useSyncExternalStore(panel.subscribe, panel.getState);

  const waiting = jobs.filter(needsAttention);
  const working = jobs.filter(
    (job) => !needsAttention(job) && !isDone(job) && job.state !== 'cancelled',
  );
  const recent = jobs
    .filter((job) => isDone(job) || job.state === 'cancelled')
    .slice(-RECENT)
    .reverse();
  const retryable = waiting.filter((job) => job.state === 'failed' && job.cause !== 'unavailable');

  return (
    <Sheet
      open={open}
      onClose={panel.close}
      title={es.printing.sheetTitle}
      subtitle={es.printing.sheetSubtitle}
      {...(retryable.length > 1
        ? {
            footer: (
              <Button
                variant="primary"
                onClick={() => {
                  for (const job of retryable) queue.retry(job.id);
                }}
              >
                {es.printing.actions.retryAll(retryable.length)}
              </Button>
            ),
          }
        : {})}
    >
      {jobs.length === 0 ? (
        <EmptyState icon="printer" title={es.printing.emptyTitle}>
          {es.printing.empty}
        </EmptyState>
      ) : (
        <>
          <Group title={es.printing.needsYou} jobs={waiting} />
          <Group title={es.printing.working} jobs={working} />
          <Group title={es.printing.recent} jobs={recent} />
        </>
      )}
    </Sheet>
  );
}

/**
 * The same bar on a locked device (#141): that tickets did not print, never which, and no way
 * to the list from there. The list is for a person who entered (`PrintAttention`).
 */
export function PrintAttentionLocked() {
  const count = usePrintJobs().filter(needsAttention).length;
  return (
    <div role="status" className="print-bar-region">
      {count > 0 && (
        <div className="print-bar">
          <Icon name="printer" />
          <b>{es.printing.attention(count)}</b>
        </div>
      )}
    </div>
  );
}

/**
 * The bar that says a ticket did not print, the sheet it opens and the element the system's
 * print dialog prints from. Rendered once, by the frame, above every screen.
 */
export function PrintAttention() {
  const { panel } = usePrinting();
  const count = usePrintJobs().filter(needsAttention).length;
  return (
    <>
      {/* Always in the page, so a screen reader announces what appears inside it. */}
      <div role="status" className="print-bar-region">
        {count > 0 && (
          <div className="print-bar">
            <Icon name="printer" />
            <b>{es.printing.attention(count)}</b>
            <button type="button" className="print-bar-action" onClick={panel.open}>
              {es.printing.attentionAction}
            </button>
          </div>
        )}
      </div>
      <PrintJobsSheet />
      <SystemPrintHost />
    </>
  );
}
