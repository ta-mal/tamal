-- #343: the read RPCs say how many POS sales are held for review, and for how much.
--
-- A POS order whose change is flagged (permission_missing, sync_conflict, identity_unverified, or a
-- merge-away that still has money) is held: its sales count at the order's last clean version, or
-- not at all for a new order, until an owner, admin or manager clears it (TM-291,
-- 20261208200000_pos_sales_facts.sql; ERMO, 2026-12-07). Until now every reader left those sales
-- out without saying so, and only someone who opened the back office's review list
-- (GET /v1/sales/review) saw them. Now the answer's meta carries them (mermia_contracts.rpc.Meta,
-- `held_sales`), so the agent can say "hay 3 ventas por $1,234.50 en revisión":
--
--   "held_sales": {"count": 3, "amount": {"raw": 123450, "text": "$1,234.50"},
--                  "counted": {"raw": 50000, "text": "$500.00"}}
--
-- - count: the held orders (stored gaps `held: <flag>`) of the answer's days at the locations it
--   covers that the caller sees; `amount`: their totals as the tablet last sent them (IVA
--   included), in centavos; `counted`: what the sales figures already count of them, their last
--   clean version's ticket (0 for a new order), so nobody adds `amount` on top of a figure that
--   holds part of it. The key is left out when there are none, and for a caller without
--   reports.read.
-- - Which answers: every period answer about sales (app.rpc_ok with `r`: the days of
--   `period_resolved`), not get_dish_margin (a cost date over all the caller's locations) nor
--   get_cost_alerts (a price window), told apart by their data's `match` and `price_moves` keys;
--   compare_periods (no `r`: one count over the days of both periods, each order once); and the
--   no_data answers that go through app.sales_no_data (get_sales_summary, compare_periods,
--   compare_locations, get_cancellations), where held sales may be why the period looks empty.
--   get_data_status and the answers with no period carry none.
-- TODO: #423 the no_data answers of get_top_dishes, get_sales_breakdown, get_food_cost_pct and
-- get_menu_engineering (app.rpc_error directly) carry no held_sales yet.
--
-- No table, no write. The gaps are backend-only and the readers run as the person (authenticated,
-- no service role), so the count comes from a definer that checks the tenant and the locations
-- itself, as app.sales_recounting_days does (20261209200000_pos_cutover_batches.sql section 8).
-- Not in this migration: the owner's daily summary (#214) names held sales when it is built.

-- 1. The held POS sales of the caller's locations on [f, t], and on [f2, t2] when given ------------
-- Null when none, for another tenant's location ids, without a person's claims, or for a caller
-- without reports.read (a cashier's token: the readers refuse it first, this is the second lock).
-- `counted` reads the order's ticket by its key, as the back office's review list does
-- (counted_total, mermia_api.v1.sales_review_data), and only as the sales readers count it
-- (app.paid_tickets: paid, not a voids-only ticket, of an applied batch; nothing on a day still being re-counted after
-- a move of the Tamal start date, which app.sales_totals leaves out). Each sum is capped at 999,999,999,999,999.99
-- pesos, the most app.fmt_money writes (no real period comes near it; a tablet's order total is at
-- most 2^53 - 1 centavos, so many of them could pass it).
create function app.sales_held(locs uuid[], f date, t date, f2 date default null, t2 date default null)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when count(*) > 0 then jsonb_build_object(
    'count', count(*),
    'amount', app.money(least(sum(o.total), 99999999999999999)),
    'counted', app.money(least(greatest(coalesce(sum(k.total), 0), -99999999999999999), 99999999999999999)))
  end
  from public.pos_sales_gap g
  join public.pos_order o on o.tenant_id = g.tenant_id and o.id = g.order_id
  left join public.sale_ticket k
    on k.tenant_id = g.tenant_id and k.id = app.pos_sales_fact_id(g.tenant_id, 'order', g.order_id)
   and k.status = 'paid' and not k.voids_only
   and exists (select 1 from public.import_batch b
               where b.tenant_id = k.tenant_id and b.id = k.batch_id and b.status = 'applied')
   and not exists (select 1 from app.sales_recounting_days(array[g.location_id], g.business_date, g.business_date))
  where g.tenant_id = app.current_tenant_id()
    and app.has_permission('reports.read')
    and g.location_id = any (locs)
    and app.can_see_location(g.location_id)
    and g.reason like 'held: %'
    and (g.business_date between f and t or g.business_date between f2 and t2)
$$;

-- The meta with its `held_sales` key when there are some, unchanged otherwise.
create function app.with_held_sales(meta jsonb, held jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select case when held is null then meta else meta || jsonb_build_object('held_sales', held) end
$$;

-- 2. Every period answer about sales, and compare_periods' two periods ----------------------------
-- As 20261210090000_sales_recounting_flag.sql, plus `held_sales`. compare_periods passes no `r`
-- (its meta has no single range); its data carries both periods (from app.resolve_period), so they
-- are read from there. get_dish_margin (data `match`) and get_cost_alerts (data `price_moves`) pass
-- an `r` that is not sales days: they get none.
create or replace function app.rpc_ok(
  data jsonb, locs uuid[], flags jsonb default '[]', coverage numeric default null, r date[] default null
) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'ok', true, 'data', data,
    'flags', coalesce(flags, '[]')
      || case when r is not null
               and coalesce(flags, '[]') @> '[{"code": "missing_days"}]'
          then app.sales_recounting_flag(locs, r[1], r[2]) else '[]'::jsonb end,
    'meta', app.with_held_sales(
      jsonb_build_object(
        'as_of', app.data_as_of(locs),
        'coverage_pct', trim_scale(round(coverage, 1)),
        'period_resolved', case when r is not null then jsonb_build_object('from', r[1], 'to', r[2]) end),
      case
        when data ? 'match' or data ? 'price_moves' then null
        when r is not null then app.sales_held(locs, r[1], r[2])
        when jsonb_typeof(data -> 'period_a') = 'object' and jsonb_typeof(data -> 'period_b') = 'object'
          then app.sales_held(locs, (data #>> '{period_a,from}')::date, (data #>> '{period_a,to}')::date,
                              (data #>> '{period_b,from}')::date, (data #>> '{period_b,to}')::date)
      end))
$$;

-- 3. A period reader's no_data answer -----------------------------------------------------------------
-- As 20261209200000_pos_cutover_batches.sql, plus `held_sales` over the period: a period whose only
-- sales are held (new orders not cleared yet) answers no_data, and the meta says why.
create or replace function app.sales_no_data(locs uuid[], f date, t date, message text) returns jsonb
language sql stable set search_path = ''
as $$
  select e || jsonb_build_object('meta', app.with_held_sales(e -> 'meta', app.sales_held(locs, f, t)))
  from (
    select app.rpc_error('no_data',
      case when exists (select 1 from app.sales_recounting_days(locs, f, t))
           then 'the period''s sales are being re-counted' else message end,
      locs) as e
  ) x
$$;

-- 4. Who may run what --------------------------------------------------------------------------------
-- As the other read-RPC helpers: the readers run as the person (authenticated), never anon.
revoke all on function
  app.sales_held(uuid[], date, date, date, date),
  app.with_held_sales(jsonb, jsonb)
  from public, anon;
grant execute on function
  app.sales_held(uuid[], date, date, date, date),
  app.with_held_sales(jsonb, jsonb)
  to authenticated, service_role;
