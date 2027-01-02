import { isApiError, type VoidsReport } from '@tamal/api-client';
import { useEffect, useMemo, useState } from 'react';
import { useVoidInfo } from '../../../local/orderStore';
import { useTabletErp } from '../../../shell/tabletErp';
import { formatCentavos } from '../../../strings';
import { time } from '../cash/Ledger';
import { usePosContext } from '../PosContext';
import { CashDifferencesList } from './CashDifferencesList';
import { type CashDifferenceRow, cashDifferencesFor } from './cashDifferences';
import { TODAY_ES as T } from './todayStrings';
import { maySeeTodaySales, TODAY_EVERY_MS, type TodayView, todayView } from './todaySales';
import { TodayCases } from './TodayDiscounts';
import { useTodayDiscounts } from './useTodayDiscounts';
import { TopDishes } from './TopDishes';
import { type DishesView, dishesView } from './dishesView';
import './today.css';

interface Shown {
  view: TodayView | null;
  /** #1859: "Lo más vendido hoy"; null when the last answer for the dishes failed. */
  dishes: DishesView | null;
  /** When the tablet got the answer on screen (only to say how fresh it is). */
  at: string | null;
  failed: boolean;
  /** The server said no (`403`): asking again will not change it. */
  refused: boolean;
}

/**
 * #1757 (proposed, recommended default "ventas-hoy"; waiter loop r36; design 08 section 5.12): a
 * manager's sales of the business day so far, on its own entry of the rail: 1 tap from anywhere,
 * 0 to read. The total, each hour as a bar, each waiter with her bills and tips, and the day's
 * best-selling dishes (#1859, "Lo más vendido hoy", `TopDishes`), all from the
 * server (`GET /v1/reports/sales`), which decides the day and tells only who holds
 * `reports.read`; asked again every minute while the screen is open. Offline it keeps the last
 * answer and says when it is from.
 */
export function TodayScreen() {
  const pos = usePosContext();
  const erp = useTabletErp();
  const allowed = pos !== null && maySeeTodaySales(pos.permissions);
  const api = erp?.api ?? null;
  const locationId = erp?.location.id ?? null;
  const [shown, setShown] = useState<Shown>({
    view: null,
    dishes: null,
    at: null,
    failed: false,
    refused: false,
  });
  const [voids, setVoids] = useState<VoidsReport | null>(null);
  // TM-2345: the day's discounts and courtesies, from the tablet's own bills
  const given = useTodayDiscounts(allowed);
  const info = useVoidInfo();
  const reasons = useMemo(
    () => Object.fromEntries(info.reasons.map((r) => [r.code, r.label])),
    [info.reasons],
  );

  const [cash, setCash] = useState<CashDifferenceRow[]>([]);

  useEffect(() => {
    if (!allowed || api === null || locationId === null) return;
    let stopped = false;
    const ask = () => {
      const query = (group_by: 'hour' | 'staff' | 'item') => ({
        query: { group_by, location_id: locationId },
      });
      Promise.all([
        api.call('getSalesReport', query('hour')),
        api.call('getSalesReport', query('staff')),
        // #1859: the dishes alone failing (an older server refuses `item`) keeps the rest, and
        // says so in their block rather than showing an older answer under a fresh total
        api.call('getSalesReport', query('item')).then(dishesView, () => null),
      ]).then(
        ([byHour, byStaff, byItem]) => {
          if (stopped) return;
          const view = todayView(byHour, byStaff);
          setShown({
            view,
            dishes: byItem,
            at: new Date().toISOString(),
            failed: false,
            refused: false,
          });
          // #1998: the day's drawer differences, read apart: a failure only hides them
          void cashDifferencesFor(
            (query) => api.call('listAlerts', { query }),
            locationId,
            view.day,
          ).then((found) => {
            if (!stopped) setCash(found);
          });
        },
        (failure: unknown) => {
          if (stopped) return;
          // a refusal shows no figure at all; anything else keeps the last answer, marked old
          const refused = isApiError(failure) && failure.status === 403;
          setShown((before) => ({
            ...(refused ? { view: null, dishes: null, at: null } : before),
            failed: true,
            refused,
          }));
        },
      );
      // #1970: the day's voids on their own, so a server without the route (or a failure) only
      // leaves the line out, never the sales; a failure keeps the last answer
      api.call('getVoidsReport', { query: { location_id: locationId } }).then(
        (answer) => {
          if (!stopped) setVoids(answer);
        },
        (failure: unknown) => {
          if (!stopped && isApiError(failure) && failure.status === 403) setVoids(null);
        },
      );
    };
    ask();
    const every = window.setInterval(ask, TODAY_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(every);
    };
  }, [allowed, api, locationId]);

  if (!allowed) return null;
  const { view, dishes, at, failed, refused } = shown;
  return (
    // the module's own heading already says "Ventas de hoy" (one section, `ModulePlaceholder`)
    <section className="today" data-testid="today" aria-label={T.title}>
      {view !== null && (
        <p className="today-sub" data-testid="today-day">
          {T.day(view.day)}
        </p>
      )}

      {failed && (
        <p className="today-note is-error" role="alert" data-testid="today-failed">
          {refused ? T.refused : at === null ? T.failed : T.failedStale(time(at))}
        </p>
      )}
      {view === null ? (
        !failed && (
          <p className="today-note" role="status">
            {T.loading}
          </p>
        )
      ) : (
        <>
          <div className="today-total" data-testid="today-total-card">
            <p className="today-label">{T.sold}</p>
            <p className="today-big" data-testid="today-total">
              {formatCentavos(view.total)}
            </p>
            <p className="today-meta">
              <span data-testid="today-bills">{T.bills(view.bills)}</span>
              <span data-testid="today-tips">{T.tips(formatCentavos(view.tips))}</span>
            </p>
            {view.refunds > 0 && (
              <p className="today-meta" data-testid="today-refunds">
                {T.refunds(formatCentavos(view.refunds))}
              </p>
            )}
            {view.walkouts.count > 0 && (
              <p className="today-meta" data-testid="today-walkouts">
                {T.walkouts(view.walkouts.count, formatCentavos(view.walkouts.amount))}
              </p>
            )}
            {at !== null && !failed && (
              <p className="today-fresh" data-testid="today-updated">
                {T.updated(time(at))}
              </p>
            )}
          </div>

          <TodayCases
            voids={voids}
            given={given}
            reasons={reasons}
            timeZone={info.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
          />

          <div className="today-columns">
            <section className="today-block" aria-labelledby="today-hours">
              <h3 id="today-hours">{T.byHour}</h3>
              {view.hours.length === 0 ? (
                <p className="today-note" data-testid="today-none">
                  {T.none}
                </p>
              ) : (
                <ol className="today-hours" data-testid="today-hours">
                  {view.hours.map((h) => (
                    <li key={h.key} data-hour={h.key}>
                      <span className="today-hour">{h.label}</span>
                      <span className="today-bar" aria-hidden="true">
                        <span style={{ inlineSize: `${String(h.share)}%` }} />
                      </span>
                      <span className="today-amount">{formatCentavos(h.amount)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <div className="today-side">
              <section className="today-block" aria-labelledby="today-waiters">
                <h3 id="today-waiters">{T.byWaiter}</h3>
                {view.waiters.length === 0 ? (
                  <p className="today-note">{T.noneByWaiter}</p>
                ) : (
                  <ul className="today-waiters" data-testid="today-waiters">
                    {view.waiters.map((w) => (
                      <li key={w.id} data-staff-id={w.id}>
                        <span className="today-name">{w.name}</span>
                        <span className="today-amount">{formatCentavos(w.amount)}</span>
                        <span className="today-waiter-line">
                          {T.waiterLine(w.bills, formatCentavos(w.tips))}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {/* a new block when the dishes go missing: an open "Ver todos" closes for good */}
              <TopDishes key={dishes === null ? 'none' : 'some'} view={dishes} />
            </div>
          </div>
          <CashDifferencesList rows={cash} />
        </>
      )}
    </section>
  );
}
