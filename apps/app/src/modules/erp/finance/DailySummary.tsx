import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  type Alert,
  isApiError,
  type SalesReviewItem,
  type StatementPeriod,
} from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { Sheet } from '../../pos/floor/FloorSheet';
import '../../pos/floor.css';
import { ShareSheet } from '../ShareSheet';
import { useBusinessDate } from './businessDay';
import {
  digestText,
  lastDay,
  longDay,
  type Place,
  searched,
  soldParts,
  type Told,
  upper,
  waterfall,
  weekday,
  weekOf,
} from './daily';
import { addDays } from './periods';
import { isLoss, missingItems, percentOf, pesos } from './summary';
import { DAILY_ES as T, SUMMARY_ES } from './summaryStrings';
import './daily.css';

type Lines = StatementPeriod['lines'];

/** The days the summary reads, and the last one with sales. */
function useDays({ api, onExpired }: AdminContextValue, today: string) {
  const fetchIt = useCallback(async () => {
    const query = { ...searched(today), granularity: 'day' as const };
    const { periods } = await api.call('getIncomeStatement', { query });
    return { today, days: periods, day: lastDay(periods, today) };
  }, [api, today]);
  const { data, failed, reload } = useServerData(fetchIt, today, onExpired, T.error);
  return { found: data?.today === today ? data : null, failed, reload };
}

/** The way in from Resumen: absent while it loads and when there is no day to tell. */
export function DailyEntry({ admin, onOpen }: { admin: AdminContextValue; onOpen: () => void }) {
  const today = useBusinessDate();
  const day = useDays(admin, today).found?.day ?? null;
  if (day === null) return null;
  const shut = day !== addDays(today, -1);
  return (
    <button type="button" className="card card-glass daily-entry" onClick={onOpen}>
      <span>
        <strong>{shut ? T.sinVentasAyer : T.titulo(weekday(day))}</strong>
        <small>{shut ? T.ultimo(longDay(day)) : T.entrada}</small>
      </span>
      <Icon name="open" />
    </button>
  );
}

interface Read {
  day: string;
  tickets: number;
  /** Null when one of the reads beside the figures failed: the figures still show. */
  places: Place[] | null;
  held: SalesReviewItem[] | null;
  alerts: Alert[] | null;
}

/**
 * "Tu resumen del sábado" (#214): the last day with sales, told short. The money is one
 * read of the income statement by day, the same one behind Resumen and Desglose, so the figures
 * and the charts cannot differ; no model writes any of it.
 */
export function DailySummary({
  admin,
  onBack,
  onDay,
  onOpenExpenses,
  onAlerts,
}: {
  admin: AdminContextValue;
  onBack: () => void;
  /** Resumen on that day. */
  onDay: (day: string) => void;
  onOpenExpenses: (() => void) | undefined;
  onAlerts: (() => void) | undefined;
}) {
  const { api, locations, onExpired } = admin;
  const today = useBusinessDate();
  const { found, failed: noDays, reload: readDays } = useDays(admin, today);
  const day = found?.day ?? null;
  const fetchIt = useCallback(async (): Promise<Read | null> => {
    if (day === null) return null;
    const range = { start: day, end: day };
    const optional = <T,>(read: Promise<T>): Promise<T | null> =>
      read.catch((e: unknown) => {
        if (isApiError(e) && e.status === 401) throw e;
        return null;
      });
    const [dashboard, places, review, alerts] = await Promise.all([
      api.call('getDashboard', { query: range }),
      // shortcut: one read per branch, fine for 2 to 10; upgrade with a statement by branch
      optional(
        Promise.all(
          (locations.length < 2 ? [] : locations).map(async ({ id, name }) => {
            const query = { ...range, location_id: id, granularity: 'total' as const };
            const { lines } = (await api.call('getIncomeStatement', { query })).total;
            return { id, name, sales: lines.net_sales, profit: lines.net_profit };
          }),
        ),
      ),
      optional(api.listAll('listSalesReview', { query: range })),
      optional(api.listAll('listAlerts', { query: { limit: 200 } })),
    ]);
    return {
      day,
      tickets: dashboard.tickets.value,
      places: places?.sort((a, b) => a.profit - b.profit) ?? null,
      // only an order that counts nowhere is missing from the sales
      held:
        review?.filter(
          (r): r is SalesReviewItem => r.kind === 'order' && r.counted_total === null,
        ) ?? null,
      alerts: alerts?.filter((a) => a.status === 'open') ?? null,
    };
  }, [api, day, locations]);
  const { data, failed, reload } = useServerData(fetchIt, day, onExpired, T.error);
  const told = data !== null && data.day === day ? data : null;
  const lines = found?.days.find((d) => d.start === day);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const [sharing, setSharing] = useState(false);

  const body = (): ReactNode => {
    if (noDays !== null || failed !== null) {
      return (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {noDays ?? failed}
          </p>
          <button
            type="button"
            className="btn btn-outline"
            onClick={noDays === null ? reload : readDays}
          >
            {SUMMARY_ES.retry}
          </button>
        </div>
      );
    }
    if (found !== null && day === null) return <p className="hint">{T.sinVentasAyer}</p>;
    if (found === null || told === null || lines === undefined || day === null) {
      return (
        <div className="finance-skeleton" role="status" aria-label={T.loading}>
          <span className="finance-bone finance-bone-hero" />
          <span className="finance-bone" />
          <span className="finance-bone" />
        </div>
      );
    }
    const before = found.days.find((d) => d.start === addDays(day, -7))?.lines.net_sales ?? 0;
    const d: Told = { date: day, lines: lines.lines, tickets: told.tickets, before };
    const places = told.places ?? [];
    const [a, amount, b] = soldParts(d);
    return (
      <>
        <div className="daily">
          <div>
            <Hero day={d} />
            <p className="card card-glass daily-told">
              {a}
              <strong className="mono">{amount}</strong>
              {b}
            </p>
            <Waterfall lines={lines.lines} />
          </div>
          <div>
            <Week days={found.days} day={day} />
            {places.length > 1 && <Places places={places} />}
            <Review
              held={told.held ?? []}
              alerts={told.alerts ?? []}
              missing={lines.quality.missing_es ?? []}
              onOpenExpenses={onOpenExpenses}
              onAlerts={onAlerts}
            />
            {(told.places === null || told.held === null || told.alerts === null) && (
              <p className="finance-detail-error" role="status">
                {T.partial}{' '}
                <button type="button" className="finance-missing-link" onClick={reload}>
                  {SUMMARY_ES.retry}
                </button>
              </p>
            )}
          </div>
        </div>
        <div className="daily-foot">
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              onDay(day);
            }}
          >
            {T.inFinance}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setSharing(true);
            }}
          >
            <Icon name="share" />
            {T.share}
          </button>
        </div>
        {sharing && (
          <ShareSheet
            text={digestText(
              admin.tenantName,
              d,
              places.length > 1 ? places : [],
              told.held?.length ?? 0,
              told.alerts?.length ?? 0,
            )}
            onClose={() => {
              setSharing(false);
            }}
          />
        )}
      </>
    );
  };

  return (
    <div className="finance daily-page">
      <header className="daily-head">
        <button type="button" className="daily-back" onClick={onBack}>
          <Icon name="back" />
          {T.volver}
        </button>
        <h2 ref={title} tabIndex={-1}>
          {T.titulo(weekday(day ?? addDays(today, -1)))}
        </h2>
      </header>
      {body()}
    </div>
  );
}

function Hero({ day: { date, lines } }: { day: Told }) {
  const profit = lines.net_profit;
  const loss = isLoss(profit);
  const pct = percentOf(Math.abs(profit), lines.net_sales);
  return (
    <section
      className={loss ? 'finance-hero is-loss' : 'finance-hero'}
      aria-label={loss ? SUMMARY_ES.result.loss : SUMMARY_ES.result.profit}
    >
      <div className="finance-hero-main">
        <p className="finance-hero-label">
          {loss ? SUMMARY_ES.result.loss : SUMMARY_ES.result.profit}, {longDay(date)}
        </p>
        <p className="daily-won">
          {T.won(loss)}{' '}
          <span className="finance-hero-value mono" data-testid="daily-profit">
            {pesos(Math.abs(profit))}
          </span>
        </p>
        {pct !== null && <p className="finance-result-sub">{T.ofSales(pct)}</p>}
      </div>
    </section>
  );
}

/** "A dónde se fue lo que vendiste": each piece starts where the one before it ends. */
function Waterfall({ lines }: { lines: Lines }) {
  const id = useId();
  const loss = isLoss(lines.net_profit);
  return (
    <section className="card card-glass" aria-labelledby={id}>
      <h3 id={id}>{T.split(loss)}</h3>
      <ul className="daily-pieces" data-testid="daily-pieces">
        {waterfall(lines).map((p) => (
          <li key={p.key} className={`is-${p.key}${loss ? ' is-loss' : ''}`}>
            <span>{p.key === 'rest' ? T.rest(loss) : T.piece[p.key]}</span>
            <strong className="mono">{pesos(p.centavos)}</strong>
            <span className="daily-track" aria-hidden="true">
              <span style={{ left: `${p.from}%`, width: `${p.width}%` }} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The seven days up to the one told; a tap on a day says its sales. */
function Week({ days, day }: { days: readonly StatementPeriod[]; day: string }) {
  const id = useId();
  const [picked, setPicked] = useState(day);
  const week = weekOf(days, day);
  const top = Math.max(...week.map((w) => w.sales));
  const short = (date: string) => weekday(date).slice(0, 3);
  const said = (sales: number) => (sales === 0 ? T.noSales : pesos(sales));
  const on = week.find((w) => w.date === picked) ?? { date: day, sales: 0 };
  return (
    <section className="card card-glass" aria-labelledby={id}>
      <h3 id={id}>{T.week}</h3>
      <p className="daily-picked" role="status">
        {upper(longDay(on.date))}: <strong className="mono">{said(on.sales)}</strong>
      </p>
      <ul className="daily-week">
        {week.map((w) => (
          <li key={w.date}>
            <button
              type="button"
              aria-pressed={w.date === picked}
              // begins with the word on screen, so it can be asked for by voice
              aria-label={
                longDay(w.date).replace(weekday(w.date), short(w.date)) + `: ${said(w.sales)}`
              }
              onClick={() => {
                setPicked(w.date);
              }}
            >
              <span className="daily-bar" style={{ height: `${(w.sales / top) * 88}px` }} />
              <span>{short(w.date)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Places({ places }: { places: readonly Place[] }) {
  const id = useId();
  return (
    <section className="card card-glass" aria-labelledby={id}>
      <h3 id={id}>{T.places}</h3>
      <ul className="daily-rows">
        {places.map((p) => (
          <li key={p.id} className="daily-row">
            <span>
              {p.name}
              <small>{T.placeSold(pesos(p.sales))}</small>
            </span>
            <span className="daily-much">
              <small>{T.placeWon(isLoss(p.profit))}</small>
              <strong className={isLoss(p.profit) ? 'mono is-lost' : 'mono'}>
                {pesos(Math.abs(p.profit))}
              </strong>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** How many alerts are named; Alertas has them all. */
const SHOWN = 3;

/** What to look at, each a way to where it lives; without one it only says it. */
function Review({
  held,
  alerts,
  missing,
  onOpenExpenses,
  onAlerts,
}: {
  held: readonly SalesReviewItem[];
  alerts: readonly Alert[];
  missing: readonly string[];
  onOpenExpenses: (() => void) | undefined;
  onAlerts: (() => void) | undefined;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const rows: { text: string; detail?: string; go: (() => void) | undefined }[] = [
    ...(held.length === 0
      ? []
      : [
          {
            text: T.held(held.length),
            go: () => {
              setOpen(true);
            },
          },
        ]),
    ...(alerts.length === 0
      ? []
      : [
          {
            text: T.alerts(alerts.length),
            detail:
              alerts
                .slice(0, SHOWN)
                .map((a) => a.title_es)
                .join('; ') + (alerts.length > SHOWN ? T.more(alerts.length - SHOWN) : ''),
            go: onAlerts,
          },
        ]),
    ...missingItems(missing).map((m) => ({
      text: m.text,
      go: m.to === 'expenses' ? onOpenExpenses : undefined,
    })),
  ];
  if (rows.length === 0) return null;
  return (
    <section className="card card-glass" aria-labelledby={id}>
      <h3 id={id}>{T.review}</h3>
      <ul className="daily-rows">
        {rows.map(({ text, detail, go }) => {
          const words = (
            <span>
              {text}
              {detail !== undefined && <small>{detail}</small>}
            </span>
          );
          return (
            <li key={text}>
              {go === undefined ? (
                <div className="daily-row">{words}</div>
              ) : (
                <button type="button" className="daily-row" onClick={go}>
                  {words}
                  <Icon name="open" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {open && (
        <Sheet
          title={T.heldTitle}
          subtitle={T.heldWhy}
          onClose={() => {
            setOpen(false);
          }}
        >
          <ul className="daily-rows">
            {held.map((h) => (
              <li key={h.order_id} className="daily-row">
                <span>
                  {T.ticket(h.folio)}
                  <small>{h.why_es}</small>
                </span>
                <strong className="mono">{pesos(h.total)}</strong>
              </li>
            ))}
            <li className="daily-row">
              <strong>{T.heldTotal}</strong>
              <strong className="mono">{pesos(held.reduce((s, h) => s + h.total, 0))}</strong>
            </li>
          </ul>
        </Sheet>
      )}
    </section>
  );
}
