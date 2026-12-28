-- TM-1687: the sales facts are net of dish refunds, on the business date each was refunded
-- (docs/decisions/money.md, 2026-12-27).
--
-- A dish refund (`dish_refunded`, #1679) of a closed bill becomes a sale_ticket of its own with
-- negative amounts, its sale_line rows and a negative payment, tied to the bill's ticket by
-- `refund_of`. Every reader that adds up tickets or lines is then net of refunds by itself. What
-- changes here is what must not be net, or would miscount:
--
-- 1. a refund is no ticket: app.v_ticket_days, app.paid_tickets, app.breakdown_rows;
-- 2. the food of a refunded dish was used: app.v_item_sales_daily says how much of its figures was
--    refunded, and what works out a cost from units (app.item_cost_rows, app.ingredient_spend)
--    adds it back;
-- 3. the income statement and the dishes' performance: a day with only refunds is a Tamal day, not
--    an import, and the ratios (discounts, sales with no recipe) come from the sales alone.
--
-- The money is worked out by tamal_pos_core.dish_refund (`sales_facts._refund_facts`), never here.
-- Long functions are changed on the text the database holds, as 20261227120000_pos_line_hold.sql
-- does; each change raises unless its text is found exactly once.

alter table public.sale_ticket add column refund_of uuid;
alter table public.sale_ticket add foreign key (tenant_id, refund_of)
  references public.sale_ticket (tenant_id, id) on delete restrict;
create index sale_ticket_refund_of_idx on public.sale_ticket (tenant_id, refund_of);
comment on column public.sale_ticket.refund_of is
  'The ticket this one refunds dishes of: negative amounts, on the business date of the refund. It counts in every sum and never as a ticket.';

create function pg_temp.patch(fn regprocedure, variadic changes text[]) returns void language plpgsql as $$
declare
  src text := pg_get_functiondef(fn);
begin
  for i in 1 .. cardinality(changes) by 2 loop  -- old text, new text, ...
    if (length(src) - length(replace(src, changes[i], ''))) / length(changes[i]) <> 1 then
      raise exception '%: not found once: %', fn, changes[i];
    end if;
    src := replace(src, changes[i], changes[i + 1]);
  end loop;
  execute src;
end
$$;

-- Writing the facts -----------------------------------------------------------------------------

-- As 20261208200000_pos_sales_facts.sql, with the ticket's refunds first.
create or replace function app.pos_sales_remove(t uuid, tid uuid) returns void
language plpgsql set search_path = ''
as $$
declare
  b uuid;
begin
  select s.batch_id into b from public.sale_ticket s where s.tenant_id = t and s.id = tid;
  if b is null then
    return;
  end if;
  perform app.pos_sales_remove(t, s.id) from public.sale_ticket s where s.tenant_id = t and s.refund_of = tid;
  delete from public.payment y where y.tenant_id = t and y.ticket_id = tid;
  delete from public.sale_line l where l.tenant_id = t and l.ticket_id = tid;
  delete from public.sale_ticket s where s.tenant_id = t and s.id = tid;
  update public.import_batch ib set applied_at = now() where ib.tenant_id = t and ib.id = b and ib.applied_at < now();
end
$$;

-- The business date of a refund. Never before its bill's: a tablet with a slow clock would put it
-- on a day before the sale (or before the location's cut-over date, whose sales are SR's).
create function app.pos_sales_refund_day(t uuid, loc uuid, p_bill_day date, p_at timestamptz) returns date
language sql stable set search_path = ''
as $$
  select greatest(p_bill_day, ((p_at at time zone l.timezone) - l.business_day_cutoff::interval)::date)
  from public.location l where l.tenant_id = t and l.id = loc
$$;
revoke all on function app.pos_sales_refund_day(uuid, uuid, date, timestamptz) from public;

-- The refunds of a bill's facts, as tickets of their own; one already written as it is stays.
create function app.pos_sales_write_refunds(t uuid, loc uuid, tid uuid, p_facts jsonb) returns void
language plpgsql set search_path = ''
as $$
declare
  bill public.sale_ticket;
  refunds constant jsonb := p_facts -> 'refunds';
  r jsonb;
  rid uuid;
  rday date;
  src uuid;
  b uuid;
begin
  select * into bill from public.sale_ticket s where s.tenant_id = t and s.id = tid;
  perform app.pos_sales_remove(t, s.id) from public.sale_ticket s
  where s.tenant_id = t and s.refund_of = tid
    and s.id not in (select app.pos_sales_fact_id(t, 'refund', (j ->> 'id')::uuid) from jsonb_array_elements(refunds) j);

  for r in select j from jsonb_array_elements(refunds) j loop
    rid := app.pos_sales_fact_id(t, 'refund', (r ->> 'id')::uuid);
    -- once written, its day stays: a location's new cutoff or timezone does not move a past refund
    rday := coalesce((select s.business_date from public.sale_ticket s where s.tenant_id = t and s.id = rid),
                     app.pos_sales_refund_day(t, loc, bill.business_date, (r ->> 'at')::timestamptz));
    continue when exists (
      select 1 from public.sale_ticket s
      where s.tenant_id = t and s.id = rid
        and (s.business_date, s.total, s.tax, s.channel, s.staff_id)
            is not distinct from (rday, (r ->> 'total')::bigint, (r ->> 'tax')::bigint, bill.channel, bill.staff_id)
        and (select coalesce(jsonb_agg(jsonb_build_array(l.external_id, l.qty, l.tax, l.net) order by l.external_id), '[]')
             from public.sale_line l where l.tenant_id = t and l.ticket_id = rid)
            = (select coalesce(jsonb_agg(jsonb_build_array(x.pos_id, x.qty, x.tax, x.net) order by x.pos_id::text), '[]')
               from app.pos_sales_lines(t, r) x));
    perform app.pos_sales_remove(t, rid);
    select x.source_id, x.batch_id into src, b from app.pos_sales_batch(t, loc, rday) x;
    insert into public.sale_ticket (id, tenant_id, location_id, source_id, external_id, batch_id, business_date,
                                    closed_at, channel, staff_id, subtotal, tax, total, status, refund_of)
    values (rid, t, loc, src, r ->> 'id', b, rday, (r ->> 'at')::timestamptz, bill.channel, bill.staff_id,
            (r ->> 'total')::bigint - (r ->> 'tax')::bigint, (r ->> 'tax')::bigint, (r ->> 'total')::bigint, 'paid', tid);
    insert into public.sale_line (id, tenant_id, location_id, source_id, external_id, batch_id, ticket_id, menu_item_id,
                                  qty, unit_price, tax, net)
    select app.pos_sales_fact_id(t, 'refund:' || (r ->> 'id'), x.pos_id), t, loc, src, x.pos_id::text, b, rid,
           x.menu_item_id, x.qty, x.unit_price, x.tax, x.net
    from app.pos_sales_lines(t, r) x;
    insert into public.payment (id, tenant_id, location_id, source_id, external_id, batch_id, ticket_id, method, amount, tip)
    values (app.pos_sales_fact_id(t, 'refund_payment', (r ->> 'id')::uuid), t, loc, src, r ->> 'payment_id', b, rid,
            (r ->> 'method')::app.payment_method, (r ->> 'total')::bigint, 0);
    update public.import_batch ib set applied_at = now() where ib.tenant_id = t and ib.id = b and ib.applied_at < now();
  end loop;
end
$$;
revoke all on function app.pos_sales_write_refunds(uuid, uuid, uuid, jsonb) from public;

do $change$
begin
  perform pg_temp.patch('app.pos_sales_bounds(uuid, uuid, date, uuid, jsonb)',
$old$    when p_facts ->> 'status' = 'paid'
$old$,
$new$    when exists (select 1 from jsonb_array_elements(coalesce(p_facts -> 'refunds', '[]')) j
                 where abs((j ->> 'total')::numeric) > 100000000)
      then 'a dish refund is above 1,000,000.00 pesos'
    when p_facts ->> 'status' = 'paid'
$new$);
  perform pg_temp.patch('app.pos_sales_project(uuid, uuid, uuid, jsonb)',
$old$  broken := app.pos_sales_bounds(t, loc, day, tid, p_facts);
$old$,
$new$  if exists (select 1 from jsonb_array_elements(coalesce(p_facts -> 'refunds', '[]')) j
             where app.pos_sales_refund_day(t, loc, day, (j ->> 'at')::timestamptz) > win.last_day) then
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'out_of_window',
      format('a dish refund is dated after %s', win.last_day));
    return 'out_of_window';
  end if;
  broken := app.pos_sales_bounds(t, loc, day, tid, p_facts);
$new$);
  perform pg_temp.patch('app.pos_sales_project(uuid, uuid, uuid, jsonb)',
$old$  -- "Data as of" is the last change$old$,
$new$  if p_facts ? 'refunds' then
    perform app.pos_sales_write_refunds(t, loc, tid, p_facts);  -- TM-1687
  end if;

  -- "Data as of" is the last change$new$,
$old$  paid := (select coalesce(sum((j ->> 'amount')::numeric), 0) from$old$,
$new$  -- TM-1687: facts with no `refunds` key come from an API older than this function (it runs for some
  -- minutes after the database migrates): its refunds stay as they are, for the hourly job to redo.
  if not p_facts ? 'refunds' and exists (select 1 from public.pos_order_event e
      where e.tenant_id = t and e.order_id = p_order_id and e.kind = 'dish_refunded') then
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'refused', 'its dish refunds are not subtracted yet (TM-1687)');
    return 'refused';
  end if;
  paid := (select coalesce(sum((j ->> 'amount')::numeric), 0) from$new$);
  -- An order that only waits for its refunds has its own lines whole: a merge into it stays cleared.
  perform pg_temp.patch('app.pos_sales_merge_target(uuid, uuid, uuid)',
    'g.reason <> ''payments_differ''',
    'g.reason <> ''payments_differ''
                      and g.detail is distinct from ''its dish refunds are not subtracted yet (TM-1687)''');
  perform pg_temp.patch('app.pos_sales_set_cutover(uuid, uuid, date, uuid)',
    'select count(*) as tickets,', 'select count(*) filter (where s.refund_of is null) as tickets,');
  -- what a held bill counts is net of its refunds of the period
  perform pg_temp.patch('app.sales_held(uuid[], date, date, date, date)', 'sum(k.total)',
    'sum(k.total + (select coalesce(sum(r.total), 0) from public.sale_ticket r
                    where r.tenant_id = k.tenant_id and r.refund_of = k.id
                      and (r.business_date between f and t or r.business_date between f2 and t2)))');
end
$change$;

-- 1. A refund is no ticket ------------------------------------------------------------------------

-- As 20261208220100_pos_voids_only_ticket.sql; a day with only refunds has 0 tickets and 0 guests.
create or replace view app.v_ticket_days with (security_invoker = true) as
select t.tenant_id, t.location_id, t.business_date,
       sum(t.total)::bigint as net_sales,
       count(*) filter (where t.refund_of is null) as tickets,
       case when bool_and(t.guests is not null or t.refund_of is not null)
            then coalesce(sum(t.guests), 0)::bigint end as guests,
       (sum(t.discount) + coalesce(sum(ld.discount), 0))::bigint as discounts
from public.sale_ticket t
join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
left join lateral (
  select sum(l.discount) as discount from public.sale_line l
  where l.tenant_id = t.tenant_id and l.ticket_id = t.id and not l.is_void
) ld on true
where b.status = 'applied' and t.status = 'paid' and not t.voids_only
group by t.tenant_id, t.location_id, t.business_date;

drop function app.paid_tickets(uuid[], date, date);
-- As 20261208220100_pos_voids_only_ticket.sql, with is_refund: its total is negative.
create function app.paid_tickets(locs uuid[], d_from date, d_to date)
returns table (id uuid, location_id uuid, business_date date, total bigint, discount bigint, staff_id uuid,
               channel app.sale_channel, at timestamptz, timezone text, is_refund boolean)
language sql stable set search_path = ''
as $$
  select t.id, t.location_id, t.business_date, t.total, t.discount, t.staff_id, t.channel,
         coalesce(t.closed_at, t.opened_at), l.timezone, t.refund_of is not null
  from public.sale_ticket t
  join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
  join public.location l on l.id = t.location_id
  where b.status = 'applied' and t.status = 'paid' and not t.voids_only
    and t.location_id = any (locs) and t.business_date between d_from and d_to
$$;
revoke all on function app.paid_tickets(uuid[], date, date) from public;
grant execute on function app.paid_tickets(uuid[], date, date) to authenticated;

do $change$
declare
  fn constant regprocedure := 'app.breakdown_rows(text, uuid[], date, date)';
begin
  perform pg_temp.patch(fn, 'not pt.voids_only as counts', 'not pt.voids_only and pt.refund_of is null as counts',
    'select pt.staff_id, sum(pt.total)::bigint as net_sales, count(*) as tickets',
    'select pt.staff_id, sum(pt.total)::bigint as net_sales, count(*) filter (where not pt.is_refund) as tickets',
    'select coalesce(pt.channel::text, ''unknown''), sum(pt.total)::bigint, count(*), 0',
    'select coalesce(pt.channel::text, ''unknown''), sum(pt.total)::bigint, count(*) filter (where not pt.is_refund), 0',
    'sum(x.total)::bigint, count(*), coalesce(h, 24)',
    'sum(x.total)::bigint, count(*) filter (where not x.is_refund), coalesce(h, 24)',
    'from (select pt.total, extract(hour', 'from (select pt.total, pt.is_refund, extract(hour');
  -- a part of the whole is 0 to 100: a group that gave back more than it sold is none of what was sold
  perform pg_temp.patch('api.get_sales_breakdown(jsonb, text, uuid)',
    'case when b.total > 0 then 100.0 * b.net_sales / b.total else 0 end',
    'case when b.total > 0 then 100.0 * greatest(b.net_sales, 0) / b.total else 0 end',
    'sum(x.net_sales) over () as total', 'sum(greatest(x.net_sales, 0)) over () as total');
  -- a period may now be negative: the change keeps its sign
  perform pg_temp.patch('api.compare_periods(text, jsonb, jsonb, uuid)',
    '''raw'', trim_scale(round(100 * (a - b) / b, 4)), ''text'', app.fmt_pct(100 * (a - b) / b, true)',
    '''raw'', trim_scale(round(100 * (a - b) / abs(b), 4)), ''text'', app.fmt_pct(100 * (a - b) / abs(b), true)');
end
$change$;

-- 2. The food of a refunded dish was used -----------------------------------------------------------

-- As 20261208220100_pos_voids_only_ticket.sql. units, gross and net are net of refunds; the two
-- new columns say how much was taken off (positive), so units + refunded_units is what was cooked.
create or replace view app.v_item_sales_daily with (security_invoker = true) as
select l.tenant_id, l.location_id, t.business_date, l.menu_item_id, 'ticket'::text as grain,
       sum(l.qty) as units, sum(l.net + l.discount)::bigint as gross,
       sum(l.discount)::bigint as discount, sum(l.net)::bigint as net,
       coalesce(-sum(l.qty) filter (where t.refund_of is not null), 0) as refunded_units,
       coalesce(-sum(l.net) filter (where t.refund_of is not null), 0)::bigint as refunded_net
from public.sale_line l
join public.sale_ticket t on t.tenant_id = l.tenant_id and t.id = l.ticket_id
join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
where b.status = 'applied' and t.status = 'paid' and not t.voids_only and not l.is_void
group by l.tenant_id, l.location_id, t.business_date, l.menu_item_id
union all
select x.tenant_id, x.location_id, x.business_date, x.menu_item_id, 'aggregate'::text,
       sum(x.units), sum(x.gross)::bigint, sum(x.discount)::bigint, sum(x.net)::bigint, 0, 0
from (
  select a.tenant_id, a.location_id, a.period_from as business_date, a.menu_item_id,
         a.units, a.gross, a.discount, a.net,
         dense_rank() over (partition by a.tenant_id, a.location_id, a.period_from
                            order by b.applied_at desc, b.id desc) as k
  from public.item_sales_agg a
  join public.import_batch b on b.tenant_id = a.tenant_id and b.id = a.batch_id
  where b.status = 'applied' and a.period_from = a.period_to
) x
where x.k = 1
  and not exists (
    select 1 from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
    where t.tenant_id = x.tenant_id and t.location_id = x.location_id
      and t.business_date = x.business_date and t.status = 'paid' and not t.voids_only
      and b.status = 'applied')
group by x.tenant_id, x.location_id, x.business_date, x.menu_item_id;

do $change$
begin
  -- `units` of a cost row: the dishes cooked; `net`: the money kept
  perform pg_temp.patch('app.item_cost_rows(uuid[], date, date)',
    'select v.location_id, v.business_date, v.menu_item_id, v.units, v.net, v.discount, c.cost, c.confidence',
    'select v.location_id, v.business_date, v.menu_item_id, v.units + v.refunded_units as units, v.net, v.discount, c.cost, c.confidence');
  perform pg_temp.patch('app.ingredient_spend(uuid, date, date)',
    'sum(v.units) as units', 'sum(v.units + v.refunded_units) as units');

  -- sales of $0 or less have no ratio: a negative one would rank as the best
  perform pg_temp.patch('app.food_cost(uuid[], date, date)',
    'nullif(round(sum(r.net_ex_iva)), 0)', 'nullif(greatest(round(sum(r.net_ex_iva)), 0), 0)');
  perform pg_temp.patch('api.get_food_cost_pct(jsonb, uuid, text)',
    'nullif(round(sum(c.net_ex_iva) filter (where c.cost is not null)), 0)',
    'nullif(greatest(round(sum(c.net_ex_iva) filter (where c.cost is not null)), 0), 0)',
    '100.0 * x.covered_net / x.total_net', '100.0 * x.covered_net / greatest(x.total_net, x.covered_net)');
  perform pg_temp.patch('api.get_top_dishes(jsonb, text, text, integer, uuid, text)',
    'nullif(round(sum(x.net_ex_iva)), 0)', 'nullif(greatest(round(sum(x.net_ex_iva)), 0), 0)',
    -- as app.dish_performance: a dish given back as often as sold is listed while it costs something
    'where metric in (''units'', ''revenue'') or x.cost is not null
    group by x.menu_item_id',
    'where metric in (''units'', ''revenue'') or x.cost is not null
    group by x.menu_item_id
    having metric not in (''units'', ''revenue'') or sum(x.units) > 0 or (sum(x.units) = 0 and max(x.cost) > 0)');
end
$change$;

-- 3. The income statement and the dishes' performance -------------------------------------------------

do $change$
declare
  fn regprocedure := 'app.income_statement_days(uuid, uuid[], date, date)';
begin
  perform pg_temp.patch(fn,
    'v.net, v.net / (1 + coalesce(pr.rate, cfg.def)) as ex',
    '(v.net + v.refunded_net) / (1 + coalesce(pr.rate, cfg.def)) as ex, -v.refunded_net / (1 + coalesce(pr.rate, cfg.def)) as back_ex',
    'coalesce(sum(x.ex) filter (where not r.has_recipe), 0) as ex_no_recipe',
    'coalesce(sum(x.ex) filter (where not r.has_recipe), 0) as ex_no_recipe,
           sum(x.back_ex) as back_ex, coalesce(sum(x.back_ex) filter (where not r.has_recipe), 0) as back_no_recipe',
    -- TM-1687: a refund is apart, so what the day sold still says its discounts and its dishes with no recipe
    'else t.total / (1 + cfg.def) end) as ex',
    'else t.total / (1 + cfg.def) end) filter (where t.refund_of is null) as ex,
           sum(t.total) filter (where t.refund_of is null) as gross,
           coalesce(sum(t.total - t.tax) filter (where t.refund_of is not null), 0)::bigint as back_ex,
           bool_or(t.refund_of is not null) as has_refund',
    'v.net_sales as gross, coalesce(v.discounts, 0) as disc,',
    'case v.grain when ''ticket'' then coalesce(te.gross, 0) else v.net_sales end as gross, coalesce(v.discounts, 0) as disc,',
    'case v.grain when ''ticket'' then te.ex else case when ag.tax between 0 and v.net_sales then v.net_sales - ag.tax else v.net_sales / (1 + cfg.def) end end as ex',
    'case v.grain when ''ticket'' then coalesce(te.ex, 0) else case when ag.tax between 0 and v.net_sales then v.net_sales - ag.tax else v.net_sales / (1 + cfg.def) end end as ex,
           coalesce(te.back_ex, 0) as back_ex, coalesce(te.has_refund, false) as has_refund',
    'select s.location_id, s.day, 0, 0, s.ex from dish_sums s',
    'select s.location_id, s.day, 0, 0, s.ex, 0, false from dish_sums s',
    'case when x.gross < 0 then 0 else round(x.ex)::bigint end as net_sales,',
    'case when x.gross < 0 then 0 else round(x.ex)::bigint end + x.back_ex as net_sales,',
    'round(x.ex * coalesce(s.ex_no_recipe / nullif(s.ex, 0), 0))::bigint end as no_recipe,',
    'round(x.ex * coalesce(s.ex_no_recipe / nullif(s.ex, 0), 0))::bigint end
             + round(x.back_ex * coalesce(s.back_no_recipe / nullif(s.back_ex, 0), 0))::bigint as no_recipe,',
    'not exists (select 1 from facts f where f.location_id = x.location_id and f.day = x.day) as is_import',
    'not x.has_refund and not exists (select 1 from facts f where f.location_id = x.location_id and f.day = x.day) as is_import');

  fn := 'app.dish_performance(uuid, uuid[], date, date)';
  perform pg_temp.patch(fn, 'select distinct f.location_id, f.day from facts f',
    'select f.location_id, f.day from facts f
    union
    -- TM-1687: a day with only refunds is a day of the POS too
    select t.location_id, t.business_date from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = ''applied''
    where t.tenant_id = p_tenant and t.location_id = any (p_locs) and t.business_date between p_start and p_end
      and t.refund_of is not null',
    -- a dish refunded as many times as it was sold keeps its row while it cost something
    'where s.units > 0', 'where s.units > 0 or (s.units = 0 and c.cost > 0)');

  -- the contract holds no negative sales (StatementLines.net_sales): a period that gave back more
  -- than it sold shows 0 and says it; one that holds more days adds them up right
  fn := 'app.read_income_statement(date, date, uuid, text)';
  perform pg_temp.patch(fn, 'select b.kind, b.ps, b.pe, sum(d.net_sales) as net_sales,',
    'select b.kind, b.ps, b.pe, greatest(sum(d.net_sales), 0) as net_sales, greatest(-sum(d.net_sales), 0) as given_back,',
    'sum(d.waste) as waste, sum(d.no_recipe) as no_recipe,',
    'sum(d.waste) as waste, greatest(least(sum(d.no_recipe), sum(d.net_sales)), 0) as no_recipe,',
    's.shortage, s.no_recipe,
', 's.shortage, s.no_recipe, s.given_back,
',
    '|| z.left_out)) as j',
    '|| z.left_out
                 || case when z.given_back = 0 then ''[]''::jsonb
                      else to_jsonb(''Se devolvió '' || regexp_replace(app.fmt_money(z.given_back::bigint), ''\.00$'', '''')
                                    || '' sin IVA más de lo que se vendió: las ventas se muestran en $0'') end)) as j');
end
$change$;

-- The refunds stored before this migration ------------------------------------------------------------
-- Their bills are listed for the hourly job, which projects them again and takes them off the list
-- (mermia_api.pos.reproject_job). One listed for a reason the job redoes stays with it, and one held
-- for a person is projected when it is cleared.
insert into public.pos_sales_gap as g (tenant_id, location_id, order_id, business_date, reason, detail)
select o.tenant_id, o.location_id, o.id, o.business_date, 'refused', 'its dish refunds are not subtracted yet (TM-1687)'
from public.pos_order o
where o.status = 'closed'
  and exists (select 1 from public.pos_order_event e
              where e.tenant_id = o.tenant_id and e.order_id = o.id and e.kind = 'dish_refunded')
  and exists (select 1 from public.sale_ticket s
              where s.tenant_id = o.tenant_id and s.id = app.pos_sales_fact_id(o.tenant_id, 'order', o.id))
on conflict (tenant_id, order_id) do update set reason = excluded.reason, detail = excluded.detail
where g.reason in ('payments_differ', 'merged_away');
