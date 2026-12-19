import { type KeyboardEvent, useCallback, useId, useMemo, useRef, useState } from 'react';
import type { Dashboard } from '@tamal/api-client';
import { connectionStatus } from '../../../connectivity/connectivity';
import { useConnectivity } from '../../../connectivity/store';
import { formatCentavos } from '../../../strings';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import './finance.css';
import {
  compareMoney,
  comparePoints,
  type MoneyChange,
  type Period,
  type PointsChange,
  periodRange,
} from './summary';
import { SUMMARY_ES as T } from './summaryStrings';

const PERIODS: readonly Period[] = ['day', 'week', 'month'];
const ALL = '';

/** Whole pesos when there are no centavos ("$50,650"), else with them. */
export function pesos(centavos: number): string {
  return centavos % 100 === 0
    ? formatCentavos(centavos).replace(/\.00$/, '')
    : formatCentavos(centavos);
}

const ARROW = { up: '▲', down: '▼', same: '■' } as const;

function Change({
  change,
  text,
  className,
}: {
  change: MoneyChange | PointsChange;
  text: string;
  className: string;
}) {
  return (
    <span className={`${className} tone-${change.tone}`} data-tone={change.tone}>
      <span aria-hidden="true">{ARROW[change.direction]}</span> {text}
      {change.tone === 'watch' && <span className="finance-review"> · {T.review}</span>}
    </span>
  );
}

function moneyText(change: MoneyChange, than: string): string {
  if (change.direction === 'same') return T.same(than);
  return `${change.sign}${pesos(change.amount)} ${change.direction === 'up' ? T.more : T.less} ${than}`;
}

function pctText(pct: string | null | undefined): string {
  if (pct === null || pct === undefined) return '';
  const n = Number(pct);
  return ` · ${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}%`;
}

interface Loaded {
  key: string;
  dashboard: Dashboard;
}

/**
 * Finanzas › Resumen (#1111): the "Ganaste" card and the three figures, with the tabs
 * Resumen | Desglose sharing the period and the branch. The numbers are the API's
 * (`GET /v1/reports/dashboard`); this only reads and says them. The period and branch live in this
 * module's state (the app keeps no URL state for modules).
 */
export function FinanceSummary({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  const [tab, setTab] = useState<'summary' | 'breakdown'>('summary');
  const [period, setPeriod] = useState<Period>('week');
  const [place, setPlace] = useState(ALL);
  const range = useMemo(() => periodRange(period, new Date()), [period]);
  const key = `${range.start}:${range.end}:${place}`;
  const ids = useId();

  const fetchIt = useCallback(
    async (): Promise<Loaded> => ({
      key,
      dashboard: await api.call('getDashboard', {
        query: {
          start: range.start,
          end: range.end,
          ...(place === ALL ? {} : { location_id: place }),
        },
      }),
    }),
    [api, key, range, place],
  );
  const { data, failed, reload } = useServerData(fetchIt, key, onExpired, T.error);
  const current = data !== null && data.key === key ? data.dashboard : null;
  const status = connectionStatus(useConnectivity());
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = tab === 'summary' ? 'breakdown' : 'summary';
    setTab(next);
    tabs.current[next]?.focus();
  };

  return (
    <div className="finance">
      <div role="tablist" aria-label={T.tabs.label} className="finance-tabs" onKeyDown={onTabKey}>
        {(['summary', 'breakdown'] as const).map((t) => (
          <button
            key={t}
            ref={(el) => {
              tabs.current[t] = el;
            }}
            type="button"
            role="tab"
            id={`${ids}-${t}`}
            aria-selected={tab === t}
            aria-controls={`${ids}-panel`}
            tabIndex={tab === t ? 0 : -1}
            className="finance-tab"
            onClick={() => {
              setTab(t);
            }}
          >
            {T.tabs[t]}
          </button>
        ))}
      </div>
      <div className="finance-controls">
        <div role="group" aria-label={T.periodLabel} className="finance-seg">
          {PERIODS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              onClick={() => {
                setPeriod(p);
              }}
            >
              {T.periods[p]}
            </button>
          ))}
        </div>
        <div className="field finance-place">
          <label htmlFor={`${ids}-place`}>{T.placeLabel}</label>
          <select
            id={`${ids}-place`}
            value={place}
            onChange={(e) => {
              setPlace(e.target.value);
            }}
          >
            <option value={ALL}>{T.allPlaces}</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
        {status !== 'online' && <span className="chip chip-warn">{T.offline}</span>}
      </div>
      <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${tab}`}>
        {tab === 'breakdown' ? (
          <p className="hint">{T.breakdownSoon}</p>
        ) : failed !== null && current === null ? (
          <div className="stack">
            <p className="notice notice-error" role="alert">
              {failed}
            </p>
            <button type="button" className="btn btn-outline" onClick={reload}>
              {T.retry}
            </button>
          </div>
        ) : current === null ? (
          <div className="finance-skeleton" role="status" aria-label={T.loading}>
            <span className="finance-bone finance-bone-hero" />
            <span className="finance-bone" />
            <span className="finance-bone" />
            <span className="finance-bone" />
          </div>
        ) : (
          <Figures d={current} period={period} />
        )}
      </div>
    </div>
  );
}

function Figures({ d, period }: { d: Dashboard; period: Period }) {
  const than = T.than[period];
  if (d.net_sales.value === 0 && d.tickets.value === 0) {
    return <p className="hint finance-empty">{T.empty[period]}</p>;
  }
  const profit = compareMoney(d.net_profit.value, d.net_profit.previous ?? null, 'income');
  const sales = compareMoney(d.net_sales.value, d.net_sales.previous ?? null, 'income');
  const cost = compareMoney(d.cost_of_goods.value, d.cost_of_goods.previous ?? null, 'cost');
  const margin = comparePoints(d.gross_margin_pct.value, d.gross_margin_pct.previous ?? null);
  const marginValue = d.gross_margin_pct.value;
  return (
    <div className="finance-grid">
      <section className="finance-hero" aria-label={T.hero}>
        <p className="finance-hero-label">{T.hero}</p>
        <p className="finance-hero-value mono" data-testid="profit">
          {pesos(d.net_profit.value)}
        </p>
        {d.net_profit.previous === null || d.net_profit.previous === undefined ? (
          <p className="finance-hero-change">{T.noPrevious}</p>
        ) : (
          <Change
            className="finance-hero-change"
            change={profit}
            text={moneyText(profit, than) + pctText(d.net_profit.change_pct)}
          />
        )}
        {(d.quality.missing_es?.length ?? 0) > 0 && (
          <p className="finance-hero-note">{d.quality.missing_es?.[0]}</p>
        )}
      </section>
      <div className="finance-figures">
        <Figure label={T.figures.sales} value={pesos(d.net_sales.value)}>
          <Change className="finance-change" change={sales} text={moneyText(sales, than)} />
        </Figure>
        <Figure label={T.figures.cost} value={pesos(d.cost_of_goods.value)}>
          <Change className="finance-change" change={cost} text={moneyText(cost, than)} />
        </Figure>
        <Figure
          label={T.figures.margin}
          value={marginValue === null ? '—' : `${Number(marginValue).toFixed(1)}%`}
        >
          <Change
            className="finance-change"
            change={margin}
            text={
              margin.direction === 'same'
                ? T.same(than)
                : `${margin.sign}${margin.points} ${T.points} ${margin.direction === 'up' ? T.more : T.less} ${than}`
            }
          />
        </Figure>
      </div>
    </div>
  );
}

function Figure({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="finance-figure card card-glass">
      <p className="finance-figure-label">{label}</p>
      <p className="finance-figure-value mono">{value}</p>
      {children}
    </div>
  );
}
