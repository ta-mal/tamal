import { P } from './printStrings';
import { printQueue, usePrintJobs } from './service';

/** The tickets the queue holds or printed lately, with what a person can do about each. */
export function PrintJobs() {
  const jobs = usePrintJobs();
  const shown = [...jobs].reverse();
  const retryable = jobs.some((held) => held.state === 'waiting' || held.state === 'failed');
  return (
    <section className="print-jobs" aria-labelledby="print-jobs-title">
      <div className="print-jobs-head">
        <h3 id="print-jobs-title">{P.jobsTitle}</h3>
        {retryable && (
          <button type="button" className="btn btn-outline" onClick={printQueue.retryAll}>
            {P.retryAll}
          </button>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="hint">{P.jobsEmpty}</p>
      ) : (
        <ul className="print-job-list">
          {shown.map((held) => (
            <li key={held.id} className="print-job" data-state={held.state}>
              <div>
                <strong>{held.job.ticket.title}</strong>
                {held.copy && <span className="chip chip-neutral">{P.copyMark}</span>}
                <span className="chip">{P.jobStates[held.state]}</span>
                {held.reason !== undefined && held.state !== 'printed' && (
                  <p className="hint">{P.reasons[held.reason]}</p>
                )}
              </div>
              <div className="row">
                {(held.state === 'waiting' || held.state === 'failed') && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      printQueue.retry(held.id);
                    }}
                  >
                    {P.retry}
                  </button>
                )}
                {held.state === 'uncertain' && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      printQueue.confirmPrinted(held.id);
                    }}
                  >
                    {P.itCameOut}
                  </button>
                )}
                {(held.state === 'printed' || held.state === 'uncertain') && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      printQueue.reprintAsCopy(held.id);
                    }}
                  >
                    {P.reprint}
                  </button>
                )}
                {held.state !== 'printing' && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      printQueue.discard(held.id);
                    }}
                  >
                    {P.discard}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
