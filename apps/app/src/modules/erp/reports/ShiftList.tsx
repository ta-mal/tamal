import { useCallback, useState } from 'react';
import type { Shift, ShiftReport } from '@tamal/api-client';
import { formatClock, paper, shiftReportTicket, type TicketContext } from '@tamal/tickets';
import { composeTicket, previewProfile, ticketToText } from '@tamal/escpos';
import { formatCentavos, S } from '../../../strings';
import { DateRow } from '../../../ui/DateRow';
import { SlidePanel } from '../../../ui/SlidePanel';
import { corteReasonWords } from '../../../local/shiftReport';
import { useServerData } from '../../admin/kit';
import { closedByOf } from '../../pos/cash/closedBy';
import { differenceOf } from '../../pos/cash/count';
import { owedOf } from '../../pos/cash/owed';
import { ZONE } from '../finance/businessDay';
import '../finance/finance.css';
import { corteAccount, type CorteLine } from './corte';
import { CORTE_ES as T } from './corteStrings';
import { inBatches } from './sales';
import type { ReportProps } from './SalesReport';
import './corte.css';

/**
 * Cortes read at a time, the latest first: each report sums a whole drawer on the server.
 * shortcut: a report per row, since a `Shift` has neither the names nor the difference that
 * stands after a recount; read `GET /v1/closed-shifts` for the rows once #2013 is on main.
 */
const STEP = 30;

const DATE = new Intl.DateTimeFormat('es-MX', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const dayOf = (date: string) => DATE.format(new Date(`${date}T00:00:00Z`)).replace(/,| de/g, '');
const signed = (amount: number) => `${amount > 0 ? '+' : ''}${formatCentavos(amount)}`;

interface Loaded {
  key: string;
  /** How many were asked for, and how many there are in the dates. */
  count: number;
  all: number;
  reports: ShiftReport[];
  context: Omit<TicketContext, 'staff'>;
}

/** Reportes › Cortes in the back office (#2063): the closed ones of the dates, the latest first. */
export function ShiftList({ admin, place, dates, picker }: ReportProps) {
  const { api, onExpired } = admin;
  const { today, range, row } = dates;
  const { start, end } = range;
  const key = [start, end, place].join(':');
  const [more, setMore] = useState({ key, count: STEP });
  const count = more.key === key ? more.count : STEP;
  const [open, setOpen] = useState<ShiftReport | null>(null);

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const [shifts, settings, location] = await Promise.all([
      // Only closed ones: an open drawer's expected cash is no one's to see here (blind count).
      api.listAll('listShifts', {
        query: {
          status: 'closed',
          start,
          end,
          limit: 200,
          ...(place === '' ? {} : { location_id: place }),
        },
      }),
      api.call('getSettings'),
      place === '' ? null : api.call('getLocation', { path: { id: place } }),
    ]);
    // by the day it sold, as the API filters it: a drawer closed days late is on its own day
    const order = (s: Shift) => `${s.business_date} ${s.close?.at ?? ''}`;
    const closed = shifts
      .filter((s) => s.close != null)
      .sort((a, b) => order(b).localeCompare(order(a)));
    return {
      key,
      count,
      all: closed.length,
      reports: await inBatches(closed.slice(0, count), (s) =>
        api.call('getShiftReport', { path: { id: s.id } }),
      ),
      context: {
        businessName: admin.tenantName,
        location: {
          name: location?.name ?? '',
          timezone: location?.timezone ?? ZONE,
          receipt: location?.receipt ?? {},
        },
        reasons: {
          ...Object.fromEntries(settings.void_reasons.map((r) => [r.code, r.label_es])),
          ...corteReasonWords(settings),
        },
      },
    };
  }, [api, admin.tenantName, place, start, end, key, count]);
  const read = useServerData(fetchIt, `${key}:${String(count)}`, onExpired, T.error);
  const { failed, reload } = read;
  // cortes of other dates or of another branch never stay under a new choice
  const data = read.data?.key === key ? read.data : null;
  const loading = failed === null && data?.count !== count;

  return (
    <div className="cortes">
      <DateRow today={today} period={row.period}>
        {picker}
      </DateRow>
      {data !== null && data.reports.length === 0 && <p className="hint">{T.empty}</p>}
      {data !== null && data.reports.length > 0 && (
        <table className="finance-table cortes-table" aria-label={T.list}>
          <thead>
            <tr>
              <th scope="col">{T.date}</th>
              <th scope="col">{T.drawer}</th>
              <th scope="col">{T.closedBy}</th>
              <th scope="col" className="num">
                {T.result}
              </th>
            </tr>
          </thead>
          <tbody>
            {data.reports.map((r) => (
              <tr key={r.shift.id}>
                <th scope="row">
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(r);
                    }}
                  >
                    {dayOf(r.shift.business_date)}
                    <small>
                      {formatClock(r.shift.close?.at ?? '', data.context.location.timezone)}
                    </small>
                  </button>
                </th>
                <td>{r.cashier_name}</td>
                <td>{r.staff_names[r.shift.close?.by ?? ''] ?? '?'}</td>
                <td className="num">
                  <Result report={r} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {failed !== null && (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {T.retry}
          </button>
        </div>
      )}
      {loading && (
        <p className="hint" role="status">
          {T.loading}
        </p>
      )}
      {data !== null && data.all > data.count && (
        <button
          type="button"
          className="btn btn-outline cortes-older"
          // not `disabled`: the keyboard stays on it while it loads
          aria-disabled={loading || failed !== null}
          onClick={() => {
            if (!loading && failed === null) setMore({ key, count: count + STEP });
          }}
        >
          {T.older}
        </button>
      )}
      {open !== null && data !== null && (
        <Corte
          report={open}
          context={{ ...data.context, staff: open.staff_names }}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

/** "Faltó $50.00", "Sobró $20.00" or "Cuadra": the API's own difference. */
function Result({ report }: { report: ShiftReport }) {
  const { kind, amount } = differenceOf(report.difference ?? 0);
  // its figures can still change: the printed corte says so too
  const review = report.shift.flags?.some((f) => f === 'sync_conflict' || f === 'totals_mismatch');
  return (
    <>
      <b className={kind === 'short' ? 'corte-short' : undefined}>
        {kind === 'exact' ? T.exact : `${T[kind]} ${formatCentavos(amount)}`}
      </b>
      {review === true && <small>{T.review}</small>}
    </>
  );
}

function Corte({
  report,
  context,
  onClose,
}: {
  report: ShiftReport;
  context: TicketContext;
  onClose: () => void;
}) {
  const { lines, uncounted } = corteAccount(report, context);
  const owed = owedOf(report);
  // the corte the tablet prints, less what only the tablet knows (`cardsNoReference`, `deliveryApps`)
  const [full] = useState(() =>
    ticketToText(
      composeTicket(
        shiftReportTicket({ report, printedAt: new Date().toISOString(), context }),
        previewProfile(58),
      ),
    ).join('\n'),
  );
  const row = (l: CorteLine, plain = false) => (
    <div key={l.key}>
      <dt>
        {l.label}
        {l.movement !== undefined && <Facts line={l} context={context} />}
      </dt>
      <dd>{plain ? formatCentavos(l.amount) : signed(l.amount)}</dd>
    </div>
  );
  return (
    <SlidePanel title={T.title(dayOf(report.shift.business_date))} onClose={onClose}>
      <div className="corte-head">
        <span>{T.drawerOf(report.cashier_name)}</span>
        <Result report={report} />
        <span>{closedByOf(report, context)}</span>
        {owed !== null && (
          <span>{S.pos.cash.resultOwed(formatCentavos(owed.total), owed.names)}</span>
        )}
      </div>
      <dl className="corte-account" aria-label={T.account}>
        {lines.map((l) => row(l, l.key === 'float'))}
        <div className="is-total" data-testid="corte-expected">
          <dt>{T.expected}</dt>
          <dd>{formatCentavos(report.expected_cash)}</dd>
        </div>
        <div className="is-total" data-testid="corte-counted">
          <dt>{T.counted}</dt>
          <dd>{formatCentavos(report.counted_cash ?? 0)}</dd>
        </div>
      </dl>
      {uncounted.length > 0 && (
        <>
          <h3 className="corte-sub">{T.uncounted}</h3>
          <dl className="corte-account" aria-label={T.uncounted}>
            {uncounted.map((l) => row(l))}
          </dl>
        </>
      )}
      <details className="corte-full">
        <summary>{T.full}</summary>
        <pre role="region" aria-label={T.full} tabIndex={0}>
          {full}
        </pre>
      </details>
    </SlidePanel>
  );
}

/** When, whose cash, who wrote it down, who allowed it and its note, in the printed corte's words. */
function Facts({ line: { movement: m }, context }: { line: CorteLine; context: TicketContext }) {
  if (m === undefined) return null;
  const name = (id: string | null | undefined) =>
    id == null ? undefined : (context.staff[id] ?? '?');
  const by = name(m.created_by);
  const allowed = name(m.authorized_by);
  return (
    <small>
      {[
        formatClock(m.created_at, context.location.timezone),
        name(m.from_staff_id),
        by === undefined ? undefined : paper.shift.by(by),
        allowed === undefined ? undefined : paper.shift.authorizedBy(allowed),
        m.note?.trim(),
      ]
        .filter(Boolean)
        .join(' · ')}
    </small>
  );
}
