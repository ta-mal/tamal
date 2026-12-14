import { P } from './printStrings';
import { printQueue, usePrintJobs } from './service';

const T = P.shiftReport;

/** What became of the corte of this shift in the print queue, in words, with a retry when it failed. */
export function ShiftPrintStatus({ shiftId }: { shiftId: string }) {
  const jobs = usePrintJobs();
  const prefix = `shift:${shiftId}:`;
  const latest = [...jobs].reverse().find((held) => held.id.startsWith(prefix));
  if (latest === undefined) return null;
  if (latest.state === 'failed') {
    return (
      <div className="notice notice-error" role="alert">
        <p>{T.failed(P.reasons[latest.reason ?? 'offline'])}</p>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => {
            printQueue.retry(latest.id);
          }}
        >
          {T.retry}
        </button>
      </div>
    );
  }
  const text = {
    waiting: latest.tries > 0 ? T.waiting : T.printing,
    printing: T.printing,
    printed: T.printed,
    uncertain: T.uncertain,
  }[latest.state];
  return (
    <p className={latest.state === 'printed' ? 'notice notice-ok' : 'notice'} role="status">
      {text}
    </p>
  );
}
