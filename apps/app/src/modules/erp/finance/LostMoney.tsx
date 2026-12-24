import { useCallback, useId, useState } from 'react';
import type { LossReport } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { Sheet } from '../../pos/floor/FloorSheet';
import '../../pos/floor.css';
import { pesos } from '../costing/costing';
import { type Asked, askInventory, LAST_COUNT, NEW_COUNT } from '../inventory/ask';
import { lostGap, lostPeriod, lostRange, lostRows, type Part, PARTS } from './losses';
import { LOST_ES as T, SUMMARY_ES } from './summaryStrings';

/** The month to date of the last day chosen, read apart from the figures of Resumen. */
export function useLostMoney(
  { api, onExpired }: AdminContextValue,
  end: string,
  today: string,
  place: string,
) {
  const range = lostRange(end, today);
  const key = `${range.start}:${range.end}:${place}`;
  const fetchIt = useCallback(async () => {
    const query = {
      start: range.start,
      end: range.end,
      ...(place !== '' && { location_id: place }),
    };
    return { key, report: await api.call('getLosses', { query }) };
  }, [api, key, range.start, range.end, place]);
  const { data, failed, reload } = useServerData(fetchIt, key, onExpired, T.error);
  const report = data !== null && data.key === key ? data.report : null;
  return { range, report, failed, reload };
}

/** "Dinero perdido" (#210): one total and the three parts it is the sum of; each opens its lines. */
export function LostMoney({
  lost: { range, report, failed, reload },
  locations,
  today,
  onInventory,
}: {
  lost: ReturnType<typeof useLostMoney>;
  locations: AdminContextValue['locations'];
  today: string;
  /** Goes to Inventario, where the navigation has it. */
  onInventory: (() => void) | undefined;
}) {
  const id = useId();
  const [open, setOpen] = useState<Part | null>(null);
  return (
    <section className="card card-glass finance-lost" aria-labelledby={id}>
      <div className="finance-lost-head">
        <h2 id={id}>{T.titulo}</h2>
        <span>{lostPeriod(range, today)}</span>
      </div>
      {report !== null ? (
        <Known
          report={report}
          locations={locations}
          current={range.end === today}
          onOpen={setOpen}
          onInventory={onInventory}
        />
      ) : failed !== null ? (
        <div className="finance-lost-invite">
          <p role="alert">{failed}</p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {SUMMARY_ES.retry}
          </button>
        </div>
      ) : (
        <span className="finance-bone" role="status" aria-label={T.cargando} />
      )}
      {report !== null && open !== null && (
        <Lines
          report={report}
          part={open}
          onClose={() => {
            setOpen(null);
          }}
          onInventory={onInventory}
        />
      )}
    </section>
  );
}

const go = (what: Asked, onInventory: () => void) => () => {
  askInventory(what);
  onInventory();
};

function Known({
  report,
  locations,
  current,
  onOpen,
  onInventory,
}: {
  report: LossReport;
  locations: AdminContextValue['locations'];
  /** Its days end today, so a count made now is in them. */
  current: boolean;
  onOpen: (part: Part) => void;
  onInventory: (() => void) | undefined;
}) {
  if (report.total === null) {
    const place = report.uncounted_location_ids[0] ?? null;
    return (
      <div className="finance-lost-invite">
        <p>
          <b>{current ? T.sinConteo : T.sinConteoPasado}</b>
          <span>{T.sinConteoTexto}</span>
        </p>
        {current && onInventory !== undefined && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={go({ tab: 'counts', id: NEW_COUNT, place }, onInventory)}
          >
            <Icon name="count" />
            {T.contar}
          </button>
        )}
      </div>
    );
  }
  const gap = lostGap(report, locations);
  return (
    <>
      <p
        className={`finance-lost-total mono${report.total > 0 ? ' is-lost' : ''}`}
        data-testid="lost"
      >
        {pesos(report.total)}
      </p>
      {gap !== null && <p className="finance-lost-gap">{gap}</p>}
      <ul aria-label={T.partes}>
        {PARTS.map((part) => (
          <li key={part}>
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                onOpen(part);
              }}
            >
              <span>{T.parte[part]}</span>
              <span className="mono">{pesos(report[part]?.value ?? 0)}</span>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="m6 4 4 4-4 4" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Lines({
  report,
  part,
  onClose,
  onInventory,
}: {
  report: LossReport;
  part: Part;
  onClose: () => void;
  onInventory: (() => void) | undefined;
}) {
  const rows = lostRows(report, part);
  const value = report[part]?.value ?? 0;
  const place = report.counted_location_ids[0] ?? null;
  return (
    <Sheet
      title={T.parte[part]}
      onClose={onClose}
      {...(part === 'shortage' &&
        onInventory !== undefined && {
          footer: (
            <button
              type="button"
              className="btn btn-outline"
              onClick={go({ tab: 'counts', id: LAST_COUNT, place }, onInventory)}
            >
              {T.verConteos}
            </button>
          ),
        })}
    >
      <div className="finance-lost-lines">
        <p className={`finance-lost-total mono${value > 0 ? ' is-lost' : ''}`}>{pesos(value)}</p>
        <p>{T.explica[part]}</p>
        {rows.length === 0 ? (
          <p>{T.nada}</p>
        ) : (
          <ul>
            {rows.map((r) => (
              <li key={r.id}>
                <span>
                  {r.name}
                  <small>{r.says}</small>
                </span>
                <span className="mono">{pesos(r.value)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
