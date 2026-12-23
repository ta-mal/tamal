-- TM-1400: card terminals per branch, each with its percentage, and the income statement's card fees by terminal
-- (contract v0.73.0, `GET/POST /v1/finance/card-terminals`, `PATCH /v1/finance/card-terminals/{id}`).
--
-- One percentage per terminal (decided by Arturo, 2026-12-22): credit and debit are not apart. A terminal is in use from
-- `starts_on` to `ends_on`, both included (no end: still in use). Never deleted: ending it is `ends_on`.
-- A card payment is of the ONLY terminal in use at its branch on the order's business day; with none, or two or more, it is of
-- none and pays the restaurant's general card_fee_pct. A branch with no terminals gets the figures it had, to the centavo.
-- A change of a terminal's percentage or days also changes past days, as a change of card_fee_pct does.
-- margin_after_card_fee of the dish costs stays on the general percentage.
--
-- Class L, read with finance.read. Writes need settings.manage on an account session, as card_fee_pct does.
-- app.income_statement_days gets one more column (card_parts), so it is dropped and created again with its revoke;
-- app.read_income_statement keeps its grants (`create or replace`).

create table public.card_terminal (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  name text not null check (btrim(name) <> '' and char_length(name) <= 120),
  fee_pct numeric(7, 4) not null check (fee_pct between 0 and 100),
  starts_on date not null,
  ends_on date check (ends_on >= starts_on),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index card_terminal_location_idx on public.card_terminal (tenant_id, location_id);
select app.tag('public.card_terminal', 'unit=percent_points', array['fee_pct']);
select app.finish_table('public.card_terminal', 'location', 'location_id');
select app.require_permission('public.card_terminal', 'finance.read');

create function app.card_terminal_on(p_tenant uuid, p_location uuid, p_day date) returns uuid
language sql stable security definer set search_path = ''
as $$
  select case when count(*) = 1 then (array_agg(t.id))[1] end
  from public.card_terminal t
  where t.tenant_id = p_tenant and t.location_id = p_location and t.starts_on <= p_day
    and (t.ends_on is null or t.ends_on >= p_day)
$$;

create function app.read_card_terminals(p_id uuid, p_after uuid, p_include_inactive boolean, p_limit int, p_location uuid default null)
returns table (id uuid, location_id uuid, name text, fee_pct numeric, starts_on date, ends_on date, version int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  if p_location is not null then
    perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, p_location);
  end if;
  return query
  select t.id, t.location_id, t.name, trim_scale(t.fee_pct), t.starts_on, t.ends_on, t.version
  from public.card_terminal t
  where t.tenant_id = w.tenant_id and (p_id is null or t.id = p_id) and t.id > p_after
    and (p_location is null or t.location_id = p_location)
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, t.location_id)
    and (p_include_inactive or p_id is not null or t.ends_on is null
         or t.ends_on >= app.menu_business_day(w.tenant_id, t.location_id))
  order by t.id limit p_limit;
end
$$;

-- The fields of a create or a change over the terminal as it is: each one present is checked.
create function app.card_terminal_apply(p_r public.card_terminal, p_values jsonb) returns public.card_terminal
language plpgsql immutable set search_path = ''
as $$
declare
  r public.card_terminal := p_r;
  k text;
begin
  if p_values ? 'name' then
    r.name := app.floor_name(p_values, 'name', 120);
  end if;
  if p_values ? 'fee_pct' then
    if coalesce(p_values ->> 'fee_pct', '') !~ '^[0-9]{1,3}([.][0-9]{1,4})?$' or (p_values ->> 'fee_pct')::numeric > 100 then
      raise exception 'fee_pct is a percentage from 0 to 100' using errcode = '22023', detail = 'fee_pct',
        hint = 'El porcentaje va de 0 a 100.';
    end if;
    r.fee_pct := (p_values ->> 'fee_pct')::numeric;
  end if;
  foreach k in array array['starts_on', 'ends_on'] loop
    if p_values ? k and p_values ->> k is not null and p_values ->> k !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception '% is a date', k using errcode = '22023', detail = k;
    end if;
  end loop;
  if p_values ? 'starts_on' then
    r.starts_on := (p_values ->> 'starts_on')::date;
  end if;
  if p_values ? 'ends_on' then
    r.ends_on := (p_values ->> 'ends_on')::date;
  end if;
  if r.starts_on is null then
    raise exception 'a start date is needed' using errcode = '22023', detail = 'starts_on';
  end if;
  if r.ends_on < r.starts_on then
    raise exception 'ends_on is not before starts_on' using errcode = '22023', detail = 'ends_on',
      hint = 'El último día no puede ser anterior al primero.';
  end if;
  return r;
exception when datetime_field_overflow or invalid_datetime_format then
  raise exception 'a date is not valid' using errcode = '22023';
end
$$;

create function app.card_terminal_audit_values(p_r public.card_terminal) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('location_id', p_r.location_id, 'name', p_r.name, 'fee_pct', trim_scale(p_r.fee_pct),
                            'starts_on', p_r.starts_on, 'ends_on', p_r.ends_on)
$$;

create function app.create_card_terminal(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w uuid := app.settings_writer();
  r public.card_terminal;
  loc uuid;
begin
  begin
    loc := (p_values ->> 'location_id')::uuid;
  exception when invalid_text_representation then
    loc := null;
  end;
  if loc is null then
    raise exception 'a location is needed' using errcode = '22023', detail = 'location_id';
  end if;
  if not exists (select 1 from public.location l where l.tenant_id = w and l.id = loc and app.can_see_location(l.id)) then
    raise exception 'location % not found', loc using errcode = 'P0002';
  end if;
  -- every field but the end is needed: one that is not there is checked as null
  r := app.card_terminal_apply(r, jsonb_build_object('name', null, 'fee_pct', null, 'starts_on', null) || p_values);
  insert into public.card_terminal as t (tenant_id, location_id, name, fee_pct, starts_on, ends_on)
  values (w, loc, r.name, r.fee_pct, r.starts_on, r.ends_on)
  returning t.* into r;
  id := r.id;
  perform app.api_audit('card_terminal.created', 'card_terminal', r.id, null, app.card_terminal_audit_values(r), p_request_id);
end
$$;

-- outcome: 'updated', 'unchanged' (the same values again write nothing and keep the version) or 'stale'.
create function app.update_card_terminal(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null, out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w uuid := app.settings_writer();
  r public.card_terminal;
  n public.card_terminal;
  key text;
begin
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (array['name', 'fee_pct', 'starts_on', 'ends_on'])) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  select * into r from public.card_terminal t
  where t.tenant_id = w and t.id = p_id and app.can_see_location(t.location_id)
  for update;
  if not found then
    raise exception 'card terminal % not found', p_id using errcode = 'P0002';
  end if;
  version := r.version;
  if p_version is not null and p_version <> r.version then
    outcome := 'stale';
    return;
  end if;
  n := app.card_terminal_apply(r, p_changes);
  if n is not distinct from r then
    outcome := 'unchanged';
    return;
  end if;
  update public.card_terminal t set name = n.name, fee_pct = n.fee_pct, starts_on = n.starts_on, ends_on = n.ends_on
  where t.tenant_id = w and t.id = p_id
  returning t.version into version;
  outcome := 'updated';
  perform app.api_audit('card_terminal.updated', 'card_terminal', p_id, app.card_terminal_audit_values(r),
                        app.card_terminal_audit_values(n), p_request_id);
end
$$;

revoke all on function app.card_terminal_on(uuid, uuid, date), app.card_terminal_apply(public.card_terminal, jsonb),
  app.card_terminal_audit_values(public.card_terminal) from public, anon, authenticated, service_role;
revoke all on function app.read_card_terminals(uuid, uuid, boolean, int, uuid), app.create_card_terminal(jsonb, text),
  app.update_card_terminal(uuid, jsonb, int, text) from public, anon, service_role;
grant execute on function app.read_card_terminals(uuid, uuid, boolean, int, uuid), app.create_card_terminal(jsonb, text),
  app.update_card_terminal(uuid, jsonb, int, text) to authenticated;

drop function app.income_statement_days(uuid, uuid[], date, date);

create function app.income_statement_days(p_tenant uuid, p_locs uuid[], p_start date, p_end date)
returns table (location_id uuid, day date, is_open boolean, is_import boolean, is_negative boolean, net_sales bigint, discounts bigint,
               cost_of_goods bigint, expenses bigint, expense_cats jsonb, payroll bigint, card_fees bigint, tips bigint,
               waste_value bigint, sales_no_recipe bigint, inventory_shortage bigint, card_parts jsonb)
language sql stable security definer set search_path = ''
as $$
  with d as (
    select l.id as location_id, g.d::date as day,
           not (l.closed_weekdays @> array[extract(isodow from g.d)::smallint]) as is_open
    from public.location l
    cross join lateral generate_series(p_start, p_end, interval '1 day') g (d)
    where l.tenant_id = p_tenant and l.id = any (p_locs)
  ), facts as (
    -- the POS orders whose sales are facts: a paid ticket of the POS source (closed, not held, after the cut-over), by the order's day
    select o.id as order_id, o.location_id, o.business_date as day
    from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = 'applied'
    join public.source sr on sr.tenant_id = t.tenant_id and sr.id = t.source_id and sr.kind = 'mermia_pos'
    join public.pos_order o on o.tenant_id = t.tenant_id and o.location_id = t.location_id
     and o.id = (case when t.external_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t.external_id::uuid end)
    where t.tenant_id = p_tenant and t.location_id = any (p_locs) and t.business_date between p_start and p_end
      and t.status = 'paid' and not t.voids_only and o.status = 'closed'
  ), cfg as (
    -- the tenant's default IVA rate: what a menu price with no rate of its own means (as the POS push reads it)
    select coalesce((tn.settings ->> 'default_tax_rate')::numeric, 0.16) as def from public.tenant tn where tn.id = p_tenant
  ), items as (
    -- the dishes of the product's view, each without its IVA at its own rate (the latest price row of the day; none or a null rate = the tenant's)
    select v.location_id, v.business_date as day, v.menu_item_id, v.net, v.net / (1 + coalesce(pr.rate, cfg.def)) as ex
    from app.v_item_sales_daily v
    cross join cfg
    left join lateral (
      select p.tax_rate as rate from public.menu_item_price p
      where p.tenant_id = p_tenant and p.menu_item_id = v.menu_item_id and p.location_id = v.location_id
        and p.effective_from <= v.business_date and (p.effective_to is null or p.effective_to >= v.business_date)
      order by p.effective_from desc, p.created_at desc limit 1
    ) pr on true
    where v.tenant_id = p_tenant and v.location_id = any (p_locs) and v.business_date between p_start and p_end
  ), rec as (
    -- one lookup per (dish, day), whatever the number of locations
    select u.menu_item_id, u.day, app.recipe_of_record(u.menu_item_id, null, u.day) is not null as has_recipe
    from (select distinct x.menu_item_id, x.day from items x) u
  ), dish_sums as (
    select x.location_id, x.day, sum(x.ex) as ex,
           coalesce(sum(x.ex) filter (where not r.has_recipe), 0) as ex_no_recipe
    from items x join rec r on r.menu_item_id = x.menu_item_id and r.day = x.day
    group by x.location_id, x.day
  ), tick_ex as (
    -- paid tickets of the day without their IVA: the POS's own (rule 5); an import's when it carries one, else at the tenant's rate
    select t.location_id, t.business_date as day,
           sum(case when sr.kind = 'mermia_pos' or t.tax between 1 and t.total then t.total - t.tax else t.total / (1 + cfg.def) end) as ex
    from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = 'applied'
    join public.source sr on sr.tenant_id = t.tenant_id and sr.id = t.source_id
    cross join cfg
    where t.tenant_id = p_tenant and t.location_id = any (p_locs) and t.business_date between p_start and p_end
      and t.status = 'paid' and not t.voids_only
    group by t.location_id, t.business_date
  ), agg_tax as (
    -- the IVA of the daily aggregate v_daily_sales picked (the latest applied batch of the day), as the file says it
    select distinct on (s.location_id, s.business_date) s.location_id, s.business_date as day, s.tax
    from public.daily_sales_agg s
    join public.import_batch b on b.tenant_id = s.tenant_id and b.id = s.batch_id and b.status = 'applied'
    where s.tenant_id = p_tenant and s.location_id = any (p_locs) and s.business_date between p_start and p_end
    order by s.location_id, s.business_date, b.applied_at desc, s.id desc
  ), day_ex as (
    -- every day with sales: the view's days, and the days with only dish rows (a "products sold" upload without the daily sales)
    select v.location_id, v.business_date as day, v.net_sales as gross, coalesce(v.discounts, 0) as disc,
           case v.grain when 'ticket' then te.ex else case when ag.tax between 0 and v.net_sales then v.net_sales - ag.tax else v.net_sales / (1 + cfg.def) end end as ex
    from app.v_daily_sales v
    cross join cfg
    left join tick_ex te on te.location_id = v.location_id and te.day = v.business_date
    left join agg_tax ag on ag.location_id = v.location_id and ag.day = v.business_date
    where v.tenant_id = p_tenant and v.location_id = any (p_locs) and v.business_date between p_start and p_end
    union all
    select s.location_id, s.day, 0, 0, s.ex from dish_sums s
    where not exists (select 1 from app.v_daily_sales v
                      where v.tenant_id = p_tenant and v.location_id = s.location_id and v.business_date = s.day)
  ), sales as (
    -- ONE rounding per location and day
    select x.location_id, x.day,
           case when x.gross < 0 then 0 else round(x.ex)::bigint end as net_sales,
           case when x.gross < 0 then 0 else round(x.disc * case when x.gross > 0 then x.ex / x.gross else 1 / (1 + cfg.def) end)::bigint end as discounts,
           case when x.gross < 0 then 0 else round(x.ex * coalesce(s.ex_no_recipe / nullif(s.ex, 0), 0))::bigint end as no_recipe,
           x.gross < 0 as is_negative,
           not exists (select 1 from facts f where f.location_id = x.location_id and f.day = x.day) as is_import
    from day_ex x
    cross join cfg
    left join dish_sums s on s.location_id = x.location_id and s.day = x.day
  ), stock as (
    select f.location_id, f.day,
           coalesce(-sum(m.value), 0)::bigint as cogs
    from facts f
    join public.stock_movement m on m.tenant_id = p_tenant and m.source_type = 'order_line' and m.source_id = f.order_id
     and m.kind in ('sale', 'sale_return')
    group by f.location_id, f.day
  ), waste as (
    select m.location_id, m.business_date as day, coalesce(-sum(m.value), 0)::bigint as waste
    from public.stock_movement m
    where m.tenant_id = p_tenant and m.location_id = any (p_locs) and m.kind = 'waste' and m.business_date between p_start and p_end
    group by m.location_id, m.business_date
  ), shortage as (
    -- what the counts found missing (negative: found more), by the movement's own day
    select m.location_id, m.business_date as day, coalesce(-sum(m.value), 0)::bigint as shortage
    from public.stock_movement m
    where m.tenant_id = p_tenant and m.location_id = any (p_locs) and m.kind = 'count_adjustment'
      and m.business_date between p_start and p_end
    group by m.location_id, m.business_date
  ), cats as (
    select u.location_id, u.day, u.category_id, sum(u.amount)::bigint as amount
    from (
      select e.location_id, e.business_date as day, e.category_id, e.amount
      from public.expense e
      where e.tenant_id = p_tenant and e.location_id = any (p_locs) and e.business_date between p_start and p_end
      union all
      select f.location_id, f.day, f.category_id, f.amount
      from unnest(p_locs) loc (id) cross join lateral (
        select loc.id as location_id, c.day, c.category_id, c.amount
        from app.daily_fixed_cost(p_tenant, loc.id, p_start, p_end) c) f
    ) u
    group by u.location_id, u.day, u.category_id
  ), spend as (
    select c.location_id, c.day, sum(c.amount)::bigint as expenses,
           jsonb_object_agg(c.category_id, c.amount) as cats
    from cats c group by c.location_id, c.day
  ), pay as (
    select loc.id as location_id, p.day, p.amount
    from unnest(p_locs) loc (id) cross join lateral app.daily_payroll(p_tenant, loc.id, p_start, p_end) p
  ), pays as (
    select f.location_id, f.day,
           sum(y.tip) as tips
    from facts f
    join public.pos_payment y on y.tenant_id = p_tenant and y.order_id = f.order_id and y.reversal_at is null
    group by f.location_id, f.day
  ), day_terminal as (
    select x.location_id, x.day, app.card_terminal_on(p_tenant, x.location_id, x.day) as terminal_id
    from (select distinct f.location_id, f.day from facts f) x
  ), charges as (
    -- what each terminal charged, tips included. This is the one place that says whose a card payment is: a terminal the
    -- payment itself names (#1399) will go first, `coalesce(y.<terminal>, t.terminal_id)`
    select f.location_id, f.day, t.terminal_id, sum(y.amount + y.tip)::bigint as charged
    from facts f
    join public.pos_payment y on y.tenant_id = p_tenant and y.order_id = f.order_id and y.reversal_at is null
     and y.method = 'card'
    join day_terminal t on t.location_id = f.location_id and t.day = f.day
    group by f.location_id, f.day, t.terminal_id
  ), fees as (
    -- ONE rounding per location, day and terminal: today a location and day has one terminal or none, so one per location and day
    select x.location_id, x.day, sum(x.fee)::bigint as fee,
           jsonb_agg(jsonb_build_object('terminal_id', x.terminal_id, 'charged', x.charged, 'fee', x.fee)) as parts
    from (select c.location_id, c.day, c.terminal_id, c.charged,
                 round(c.charged * coalesce(ct.fee_pct, app.card_fee_pct(p_tenant)) / 100 * app.card_fee_iva_factor())::bigint as fee
          from charges c
          left join public.card_terminal ct on ct.tenant_id = p_tenant and ct.id = c.terminal_id) x
    group by x.location_id, x.day
  )
  select d.location_id, d.day, d.is_open, coalesce(s.is_import, false), coalesce(s.is_negative, false),
         coalesce(s.net_sales, 0), coalesce(s.discounts, 0), coalesce(k.cogs, 0),
         coalesce(x.expenses, 0), coalesce(x.cats, '{}'::jsonb), coalesce(w.amount, 0),
         coalesce(cf.fee, 0),
         coalesce(y.tips, 0)::bigint, coalesce(z.waste, 0), coalesce(s.no_recipe, 0),
         coalesce(g.shortage, 0), coalesce(cf.parts, '[]'::jsonb)
  from d
  left join sales s on s.location_id = d.location_id and s.day = d.day
  left join stock k on k.location_id = d.location_id and k.day = d.day
  left join waste z on z.location_id = d.location_id and z.day = d.day
  left join shortage g on g.location_id = d.location_id and g.day = d.day
  left join spend x on x.location_id = d.location_id and x.day = d.day
  left join pay w on w.location_id = d.location_id and w.day = d.day
  left join pays y on y.location_id = d.location_id and y.day = d.day
  left join fees cf on cf.location_id = d.location_id and cf.day = d.day
  order by d.day, d.location_id
$$;

revoke all on function app.income_statement_days(uuid, uuid[], date, date) from public, anon, authenticated, service_role;

create or replace function app.read_income_statement(p_start date, p_end date, p_location uuid, p_granularity text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
  locs uuid[];
  result jsonb;
begin
  w := app.finance_actor('finance.read');
  if p_start is null or p_end is null or p_granularity not in ('day', 'week', 'month', 'total') then
    raise exception 'The date range is not valid.' using errcode = '22023';
  end if;
  if p_end < p_start then
    raise exception 'The date range is not valid.' using errcode = '22023', detail = 'end',
      hint = 'La fecha final no puede ser anterior a la inicial.';
  end if;
  if p_end - p_start + 1 > 366 then
    raise exception 'The date range is longer than 366 days.' using errcode = '22023', detail = 'end',
      hint = 'Pide como máximo 366 días.';
  end if;
  if p_location is not null then
    perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, p_location);
    locs := array[p_location];
  else
    select coalesce(array_agg(l.id), '{}') into locs from public.location l
    where l.tenant_id = w.tenant_id and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, l.id);
  end if;

  with r as (select * from app.income_statement_days(w.tenant_id, locs, p_start, p_end)),
  loc_info as (
    select l.id, l.name, app.menu_business_day(w.tenant_id, l.id) as today
    from public.location l where l.tenant_id = w.tenant_id and l.id = any (locs)
  ),
  day_rows as (
    -- every day of the range has a row, even with no location in scope (the answer always has its total)
    select g.d::date as day, coalesce(sum(r.net_sales), 0)::bigint as net_sales,
           coalesce(sum(r.discounts), 0)::bigint as discounts, coalesce(sum(r.cost_of_goods), 0)::bigint as cogs,
           coalesce(sum(r.expenses), 0)::bigint as expenses, coalesce(sum(r.payroll), 0)::bigint as payroll,
           coalesce(sum(r.card_fees), 0)::bigint as card_fees, coalesce(sum(r.tips), 0)::bigint as tips,
           coalesce(sum(r.waste_value), 0)::bigint as waste, coalesce(sum(r.sales_no_recipe), 0)::bigint as no_recipe,
           coalesce(sum(r.inventory_shortage), 0)::bigint as shortage
    from generate_series(p_start, p_end, interval '1 day') g (d) left join r on r.day = g.d::date
    group by g.d
  ), cat_rows as (
    select r.day, c.key::uuid as category_id, sum(c.value::bigint)::bigint as amount
    from r cross join lateral jsonb_each_text(r.expense_cats) c (key, value) group by r.day, c.key
  ), buckets as (
    -- 'p': the periods of the granularity; 't': the whole range, always
    select 'p' as kind, g.day,
           case p_granularity when 'day' then g.day when 'week' then greatest(date_trunc('week', g.day)::date, p_start)
                              when 'month' then greatest(date_trunc('month', g.day)::date, p_start) else p_start end as ps,
           case p_granularity when 'day' then g.day when 'week' then least(date_trunc('week', g.day)::date + 6, p_end)
                              when 'month' then least((date_trunc('month', g.day) + interval '1 month - 1 day')::date, p_end)
                              else p_end end as pe
    from day_rows g
    union all
    select 't', g.day, p_start, p_end from day_rows g
  ), sums as (
    select b.kind, b.ps, b.pe, sum(d.net_sales) as net_sales, sum(d.discounts) as discounts, sum(d.cogs) as cogs,
           sum(d.expenses) as expenses, sum(d.payroll) as payroll, sum(d.card_fees) as card_fees, sum(d.tips) as tips,
           sum(d.waste) as waste, sum(d.no_recipe) as no_recipe,
           sum(d.shortage) as shortage
    from buckets b join day_rows d on d.day = b.day group by b.kind, b.ps, b.pe
  ), cat_sums as (
    select b.kind, b.ps, b.pe, c.category_id, sum(c.amount) as amount
    from buckets b join cat_rows c on c.day = b.day group by b.kind, b.ps, b.pe, c.category_id having sum(c.amount) <> 0
  ), cat_json as (
    select s.kind, s.ps, s.pe,
           jsonb_agg(jsonb_build_object('category_id', s.category_id, 'name', ec.name, 'amount', s.amount)
                     order by s.amount desc, ec.name, s.category_id) as cats
    from cat_sums s join public.expense_category ec on ec.tenant_id = w.tenant_id and ec.id = s.category_id
    group by s.kind, s.ps, s.pe
  ), part_rows as (
    select r.day, (p.value ->> 'terminal_id')::uuid as terminal_id, sum((p.value ->> 'charged')::bigint)::bigint as charged,
           sum((p.value ->> 'fee')::bigint)::bigint as fee
    from r cross join lateral jsonb_array_elements(r.card_parts) p (value) group by r.day, 2
  ), part_sums as (
    select b.kind, b.ps, b.pe, c.terminal_id, sum(c.charged)::bigint as charged, sum(c.fee)::bigint as fee
    from buckets b join part_rows c on c.day = b.day group by b.kind, b.ps, b.pe, c.terminal_id
  ), part_json as (
    -- what each terminal charged and keeps (no terminal: at the general percentage); the fees add up to the line's card_fees
    select s.kind, s.ps, s.pe,
           jsonb_agg(jsonb_build_object('terminal_id', s.terminal_id, 'name', ct.name,
                       'fee_pct', trim_scale(coalesce(ct.fee_pct, app.card_fee_pct(w.tenant_id)))::text,
                       'charged', s.charged, 'fee', s.fee) order by s.fee desc, ct.name nulls last, s.terminal_id) as parts
    from part_sums s
    left join public.card_terminal ct on ct.tenant_id = w.tenant_id and ct.id = s.terminal_id
    group by s.kind, s.ps, s.pe
  ), open_days as (
    -- each location's open days of each period up to its business today; a run of them with no payroll is one island, a day with
    -- payroll starts the next
    select b.kind, b.ps, b.pe, li.id as location_id, li.name, b.day, r.payroll = 0 as missing,
           count(*) filter (where r.payroll > 0) over (partition by b.kind, b.ps, b.pe, li.id order by b.day) as island
    from buckets b
    join r on r.day = b.day
    join loc_info li on li.id = r.location_id
    where r.is_open and b.day <= li.today
  ), runs as (
    select o.kind, o.ps, o.pe,
           jsonb_agg(case when cardinality(locs) = 1 then 'Falta la nómina ' || app.payroll_dates_es(o.first_day, o.last_day)
                          else 'Falta la nómina de ' || o.name || ' ' || app.payroll_dates_es(o.first_day, o.last_day) end
                     order by o.first_day, o.name, o.location_id) as sentences
    from (select x.kind, x.ps, x.pe, x.location_id, x.name, min(x.day) as first_day, max(x.day) as last_day
          from open_days x where x.missing group by x.kind, x.ps, x.pe, x.location_id, x.name, x.island) o
    group by o.kind, o.ps, o.pe
  ), import_days as (
    select b.kind, b.ps, b.pe, li.id as location_id, li.name, b.day, r.is_import,
           count(*) filter (where not r.is_import) over (partition by b.kind, b.ps, b.pe, li.id order by b.day) as island
    from buckets b
    join r on r.day = b.day
    join loc_info li on li.id = r.location_id
    where r.is_open or r.is_import  -- a closed weekday with imported sales is in the run, one with none does not break it
  ), import_runs as (
    select o.kind, o.ps, o.pe,
           jsonb_agg('Sin costo de lo vendido ni comisiones '
                     || case when cardinality(locs) = 1 then '' else 'de ' || o.name || ' ' end
                     || app.payroll_dates_es(o.first_day, o.last_day) || ' (ventas importadas de Soft Restaurant)'
                     order by o.first_day, o.name, o.location_id) as sentences
    from (select x.kind, x.ps, x.pe, x.location_id, x.name, min(x.day) as first_day, max(x.day) as last_day
          from import_days x where x.is_import group by x.kind, x.ps, x.pe, x.location_id, x.name, x.island) o
    group by o.kind, o.ps, o.pe
  ), neg_days as (
    select b.kind, b.ps, b.pe, li.id as location_id, li.name, b.day, r.is_negative,
           count(*) filter (where not r.is_negative) over (partition by b.kind, b.ps, b.pe, li.id order by b.day) as island
    from buckets b
    join r on r.day = b.day
    join loc_info li on li.id = r.location_id
  ), neg_runs as (
    select o.kind, o.ps, o.pe,
           jsonb_agg('Ventas negativas '
                     || case when cardinality(locs) = 1 then '' else 'de ' || o.name || ' ' end
                     || case when o.first_day = o.last_day then regexp_replace(app.payroll_dates_es(o.first_day, o.last_day), '^del ', 'el ')
                             else app.payroll_dates_es(o.first_day, o.last_day) end
                     || ': revisa la importación' order by o.first_day, o.name, o.location_id) as sentences
    from (select x.kind, x.ps, x.pe, x.location_id, x.name, min(x.day) as first_day, max(x.day) as last_day
          from neg_days x where x.is_negative group by x.kind, x.ps, x.pe, x.location_id, x.name, x.island) o
    group by o.kind, o.ps, o.pe
  ), gap_rows as (
    select * from app.income_statement_gaps(w.tenant_id, locs, p_start, p_end)
  ), gaps as (
    select b.kind, b.ps, b.pe,
           count(distinct g.ref) filter (where g.gap = 'no_price') as no_price,
           count(distinct g.ref) filter (where g.gap = 'not_depleted') as not_depleted,
           coalesce(sum(g.amount) filter (where g.gap = 'unlinked_purchase'), 0) as unlinked,
           count(distinct g.ref) filter (where g.gap = 'held_order') as held
    from buckets b join gap_rows g on g.day = b.day group by b.kind, b.ps, b.pe
  ), shaped as (
    select s.kind, s.ps, s.pe,
           s.net_sales, s.cogs, s.expenses, s.payroll, s.card_fees, s.tips, s.discounts, s.waste, s.shortage, s.no_recipe,
           coalesce(gp.no_price, 0) as no_price, coalesce(gp.not_depleted, 0) as not_depleted,
           coalesce(gp.unlinked, 0) as unlinked, coalesce(gp.held, 0) as held,
           s.net_sales - s.cogs - s.waste - s.shortage as gross_profit,
           s.net_sales - s.cogs - s.waste - s.shortage - s.expenses - s.payroll - s.card_fees as net_profit,
           case when s.net_sales > 0 then round(100.0 * s.no_recipe / s.net_sales, 4) else 0 end as no_recipe_pct,
           case when s.net_sales > 0
                then round(100.0 * (s.net_sales - s.cogs - s.waste - s.shortage - s.expenses - s.payroll - s.card_fees) / s.net_sales, 4) end as margin,
           coalesce(cj.cats, '[]'::jsonb) as cats, coalesce(pj.parts, '[]'::jsonb) as parts, coalesce(ru.sentences, '[]'::jsonb) || coalesce(ir.sentences, '[]'::jsonb) || coalesce(ng.sentences, '[]'::jsonb)
             || coalesce((select to_jsonb('Estoy recalculando las ventas ' || x.w || ' por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.')
                          from (select app.sales_recounting_words(locs, s.ps, s.pe) as w) x where x.w is not null), '[]'::jsonb) as sentences
    from sums s
    left join cat_json cj on (cj.kind, cj.ps, cj.pe) = (s.kind, s.ps, s.pe)
    left join part_json pj on (pj.kind, pj.ps, pj.pe) = (s.kind, s.ps, s.pe)
    left join runs ru on (ru.kind, ru.ps, ru.pe) = (s.kind, s.ps, s.pe)
    left join import_runs ir on (ir.kind, ir.ps, ir.pe) = (s.kind, s.ps, s.pe)
    left join neg_runs ng on (ng.kind, ng.ps, ng.pe) = (s.kind, s.ps, s.pe)
    left join gaps gp on (gp.kind, gp.ps, gp.pe) = (s.kind, s.ps, s.pe)
  ), periods as (
    select z.kind, z.ps,
           jsonb_build_object(
             'start', z.ps, 'end', z.pe,
             'lines', jsonb_build_object(
               'net_sales', z.net_sales, 'cost_of_goods', z.cogs, 'gross_profit', z.gross_profit,
               'expenses_by_category', z.cats, 'expenses', z.expenses, 'payroll', z.payroll, 'card_fees', z.card_fees,
               'card_fees_by_terminal', z.parts,
               'net_profit', z.net_profit,
               -- a margin the contract's percent cannot hold is left out, as a dish's food cost %: judged on the ROUNDED value (-999.99995
               -- rounds to -1000.0000, which Pct refuses)
               'net_margin_pct', case when z.margin between -999.9999 and 999.9999 then z.margin::text end,
               'tips', z.tips, 'discounts', z.discounts, 'waste_value', z.waste, 'inventory_shortage', z.shortage),
             'quality', jsonb_build_object(
               'cogs_basis', 'theoretical', 'sales_without_recipe_pct', z.no_recipe_pct::text,
               'missing_es', z.sentences
                 || case when z.no_recipe_pct >= 10
                      then to_jsonb('Margen poco confiable: ' || round(z.no_recipe_pct)::int || ' % de las ventas no tiene receta')
                    when z.no_recipe > 0
                      then to_jsonb(regexp_replace(app.fmt_money(z.no_recipe), '\.00$', '') || ' de ventas sin receta: su costo cuenta como $0')
                    else '[]'::jsonb end
                 || case when z.no_price = 0 then '[]'::jsonb
                      else to_jsonb(z.no_price || case when z.no_price = 1 then ' insumo' else ' insumos' end
                                    || ' sin precio: su costo cuenta como $0') end
                 || case when z.not_depleted = 0 then '[]'::jsonb
                      else to_jsonb(z.not_depleted || case when z.not_depleted = 1 then ' línea de venta no se descontó'
                                                           else ' líneas de venta no se descontaron' end
                                    || ' del inventario: su costo cuenta como $0') end
                 || case when z.unlinked = 0 then '[]'::jsonb
                      else to_jsonb(regexp_replace(app.fmt_money(z.unlinked), '\.00$', '')
                                    || ' de compras sin insumo no se restan: captúralas como gasto') end
                 || case when z.held = 0 then '[]'::jsonb
                      else to_jsonb(z.held || case when z.held = 1 then ' cuenta en revisión no suma'
                                                   else ' cuentas en revisión no suman' end
                                    || ' ventas ni costos') end)) as j
    from shaped z
  )
  select jsonb_build_object(
           'location_id', p_location, 'start', p_start, 'end', p_end, 'granularity', p_granularity,
           'periods', coalesce((select jsonb_agg(p.j order by p.ps) from periods p where p.kind = 'p'), '[]'::jsonb),
           'total', (select p.j from periods p where p.kind = 't'))
  into result;
  return result;
end
$$;
