-- TM-122: the ERP tables (docs/tamal/02-data-model.md section 4): stock that discounts itself,
-- counts, waste, production, purchases that start as drafts, expenses and payroll. And the alert
-- table in the vocabulary of the contract (tamal_contracts.finance.Alert).
--
-- Rules of this migration:
-- 1. The ERP is online-only (T6) and written by the backend with the service role; a person's
--    session only reads, filtered by tenant, location and permission (section 3.4).
-- 2. Ids come from the database. References are composite foreign keys (tenant_id, x_id),
--    including the two to POS tables (expense.cash_movement_id, waste_entry.order_line_id): the
--    backend writes those rows after the POS document is stored.
-- 3. Who did something (`created_by`, `started_by`, ...) is a person's id from either login (an
--    account or a PIN), so it has no foreign key, as in the POS tables.

-- =================================================================================================
-- Part 1. Alerts speak the contract: `kind` (low_stock, price_increase, inventory_variance,
-- margin_breach), `status` (open, acknowledged, resolved), `severity`, the text the owner reads,
-- who acknowledged it, and the count a variance comes from. MR-33's columns stay: one explicit
-- foreign key per subject instead of a generic subject_id, and its price and urgency columns. The
-- API builds the contract's `subject_*`, `data`, `first_seen_at` (created_at) and `last_seen_at`
-- (updated_at) from them.
alter table public.alert
  drop constraint alert_rule_known,
  drop constraint alert_status_known,
  drop constraint alert_shape,
  drop constraint alert_urgent_confirmed,
  drop constraint alert_awaits_breach;
drop index public.alert_price_jump_key;
drop index public.alert_margin_breach_key;

alter table public.alert rename column rule to kind;
update public.alert set kind = 'price_increase' where kind = 'price_jump';
-- `dismissed` was the owner acting on it, which the contract calls acknowledged
update public.alert set status = 'acknowledged' where status = 'dismissed';

alter table public.alert
  add column severity text not null default 'warning',
  add column title_es text,
  add column body_es text,
  add column acknowledged_by uuid,
  add column acknowledged_at timestamptz,
  add column stock_count_id uuid;
update public.alert set severity = 'urgent' where urgent;
-- the renamed column kept the old name of its not-blank check; the new text columns need one
alter table public.alert drop constraint rule_not_blank;
select app.add_text_checks('public.alert');

alter table public.alert
  add constraint alert_kind_known check (kind in ('low_stock', 'price_increase', 'inventory_variance', 'margin_breach')),
  add constraint alert_status_known check (status in ('open', 'acknowledged', 'resolved')),
  add constraint alert_severity_known check (severity in ('info', 'warning', 'urgent')),
  -- coalesce: a null comparison must fail the check, not pass it
  add constraint alert_shape check (coalesce(
    as_of is not null and value is not null and threshold is not null and (
      (kind = 'price_increase' and ingredient_id is not null and menu_item_id is null and location_id is null
        and stock_count_id is null and old_unit_price > 0 and new_unit_price > 0 and avg_unit_price > 0)
      or (kind = 'margin_breach' and menu_item_id is not null and location_id is not null and ingredient_id is null
        and stock_count_id is null and confidence is not null
        and old_unit_price is null and new_unit_price is null and avg_unit_price is null)
      or (kind = 'low_stock' and ingredient_id is not null and location_id is not null and menu_item_id is null
        and stock_count_id is null and old_unit_price is null and new_unit_price is null and avg_unit_price is null)
      or (kind = 'inventory_variance' and stock_count_id is not null and location_id is not null
        and menu_item_id is null and ingredient_id is null
        and old_unit_price is null and new_unit_price is null and avg_unit_price is null)), false)),
  -- R1, R4 of MR-33: an urgent row is never waiting and never on an unconfirmed dish cost
  add constraint alert_urgent_confirmed check (
    not urgent or (not awaits_confirmation and (kind <> 'margin_breach' or coalesce(confidence = 'confirmed', false)))),
  -- only a breach can wait for a confirmed cost
  add constraint alert_awaits_breach check (kind = 'margin_breach' or not awaits_confirmation);

create unique index alert_price_increase_key on public.alert (tenant_id, ingredient_id, as_of) where kind = 'price_increase';
create unique index alert_margin_breach_key on public.alert (tenant_id, location_id, menu_item_id, as_of)
  where kind = 'margin_breach';

-- `urgent` (a same-day message is due, MR-33) decides the urgent severity: set urgent, not the
-- severity. A writer that sends severity 'urgent' without urgent gets 'warning'.
create function app.alert_severity_follows_urgent() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.urgent then
    new.severity := 'urgent';
  elsif new.severity = 'urgent' then
    new.severity := 'warning';
  end if;
  return new;
end
$$;
create trigger severity_follows_urgent before insert or update on public.alert
  for each row execute function app.alert_severity_follows_urgent();

comment on column public.alert.kind is
  'low_stock | price_increase | inventory_variance | margin_breach (alert_kind_known; tamal_contracts.finance.AlertKind)';
comment on column public.alert.status is 'open | acknowledged | resolved (alert_status_known; tamal_contracts.finance.AlertStatus)';
comment on column public.alert.severity is
  'info | warning | urgent (alert_severity_known); urgent exactly when `urgent` (trigger severity_follows_urgent)';
comment on column public.alert.value is
  'percent points: the price change (price_increase) or the food cost (margin_breach); quantity on hand (low_stock); '
  'centavos of variance (inventory_variance)';
comment on column public.alert.threshold is
  'the line that fired, in the unit of `value`: percent points, the minimum quantity, or centavos';

-- MR-33's evaluator, with the new names (same logic: `rule` is `kind`, price_jump is price_increase)
create or replace function app.evaluate_cost_alerts(tenant uuid, on_date date, today date default null) returns int
language plpgsql set search_path = ''
as $$
declare
  k record;
  breach_above numeric;
  jumps int;
  breaches int;
begin
  if tenant is null or on_date is null then
    raise exception 'tenant and on_date are required' using errcode = '22023';
  end if;
  select * into k from app.cost_alert_settings();
  today := coalesce(today, app.tenant_today(tenant));
  breach_above := app.food_cost_target() + k.breach_pts;
  -- one evaluation per tenant at a time
  perform pg_advisory_xact_lock(hashtextextended('cost_alerts:' || tenant::text, 0));

  with top_spend as (
    select s.ingredient_id from app.ingredient_spend(tenant, on_date - (k.ranking_days - 1), on_date) s
    where s.spend > 0
    order by s.spend desc, s.ingredient_id
    limit k.top_ingredients
  )
  insert into public.alert (tenant_id, kind, ingredient_id, as_of, value, threshold,
                            old_unit_price, new_unit_price, avg_unit_price, urgent)
  select tenant, 'price_increase', j.ingredient_id, j.started, round(j.change_pct, 4), j.threshold_pct,
         j.old_unit_price, j.new_unit_price, j.avg_unit_price,
         100 * (j.new_unit_price - j.old_unit_price) >= k.jump_vs_last_pct * j.old_unit_price
           and j.started > today - k.fresh_days
           and j.ingredient_id in (select t.ingredient_id from top_spend t)
  from app.price_jumps(tenant, on_date - (k.fresh_days - 1), on_date) j
  on conflict (tenant_id, ingredient_id, as_of) where kind = 'price_increase' do nothing;
  get diagnostics jumps = row_count;

  with breach as (
    select s.location_id, s.menu_item_id
    from public.dish_cost_snapshot s
    where s.tenant_id = tenant and s.date = on_date and s.price_net > 0 and 100.0 * s.cost / s.price_net > breach_above
  ), episode as (
    -- first breaching day after the last snapshot within target (days without a snapshot or a
    -- price say nothing, so they neither end nor start an episode)
    select b.location_id, b.menu_item_id, (
             select min(s.date) from public.dish_cost_snapshot s
             where s.tenant_id = tenant and s.location_id = b.location_id and s.menu_item_id = b.menu_item_id
               and s.date <= on_date and s.price_net > 0 and s.date > coalesce((
                 select max(o.date) from public.dish_cost_snapshot o
                 where o.tenant_id = tenant and o.location_id = b.location_id and o.menu_item_id = b.menu_item_id
                   and o.date < on_date and o.price_net > 0 and 100.0 * o.cost / o.price_net <= breach_above),
                 '-infinity'::date)) as started
    from breach b
  ), top_dish as (
    select x.location_id, x.menu_item_id from (
      select v.location_id, v.menu_item_id,
             row_number() over (partition by v.location_id order by sum(v.net) desc, v.menu_item_id) as n
      from app.v_item_sales_daily v
      where v.tenant_id = tenant and v.business_date between on_date - (k.ranking_days - 1) and on_date
      group by v.location_id, v.menu_item_id
    ) x where x.n <= k.top_dishes
  ), head as (
    -- the breach is the episode, across all its alert rows of any status. A late recompute can
    -- merge two episodes into one; only the earliest row is the episode's (F2), and an owner's
    -- acknowledge or dismiss on it leaves the whole episode as it is
    select distinct on (a.location_id, a.menu_item_id) a.id, a.status, a.location_id, a.menu_item_id, a.as_of,
           a.urgent, a.awaits_confirmation, a.evaluated_on, e.started
    from episode e
    join public.alert a
      on a.tenant_id = tenant and a.kind = 'margin_breach'
     and a.location_id = e.location_id and a.menu_item_id = e.menu_item_id
     and a.as_of between e.started and on_date
    order by a.location_id, a.menu_item_id, a.as_of
  ), next_state as (
    -- the open head of a breach still on (the episode only holds snapshots over the limit, so a
    -- breach that ended is left as it is) takes the confidence and the food cost of the on_date
    -- snapshot together (a late CFDI can move them either way). Its urgency moves by R1-R4:
    -- - another row of the episode already used its chance (it is urgent, or it no longer waits:
    --   a later row stops waiting only once the head does, below): the head stops waiting and is
    --   never urgent (F1, one urgency per breach, R4).
    -- - unconfirmed snapshot: not urgent (R1); a waiting row keeps waiting, a row that is not
    --   waiting is never set waiting again (R4).
    -- - confirmed snapshot on a fresh day of a waiting row: its one chance (R2, R4). It stops
    --   waiting, top 10 or not, and is urgent only if in the top 10 that day.
    -- - otherwise urgent stays as it is: a row that lost urgency, never had it or already used its
    --   chance cannot gain it; a catch-up over old days confirms the tag but leaves a waiting row
    --   waiting for a fresh day.
    -- A rerun of a day older than the last one applied to the row (a range rerun) leaves it as it
    -- is: an older day never undoes the state a later day set.
    select a.id, s.confidence, round(100.0 * s.cost / s.price_net, 4) as value,
           case when s.confidence <> 'confirmed' or u.spent then false
                when a.awaits_confirmation and on_date > today - k.fresh_days
                  then exists (select 1 from top_dish t where t.location_id = a.location_id and t.menu_item_id = a.menu_item_id)
                else a.urgent end as urgent,
           a.awaits_confirmation and not u.spent
             and not (s.confidence = 'confirmed' and on_date > today - k.fresh_days) as awaits_confirmation
    from head a
    join public.dish_cost_snapshot s
      on s.tenant_id = tenant and s.location_id = a.location_id and s.menu_item_id = a.menu_item_id and s.date = on_date
    cross join lateral (
      select a.awaits_confirmation and exists (
               select 1 from public.alert o
               where o.tenant_id = tenant and o.kind = 'margin_breach' and o.location_id = a.location_id
                 and o.menu_item_id = a.menu_item_id and o.as_of between a.started and on_date and o.id <> a.id
                 and (o.urgent or not o.awaits_confirmation)) as spent
    ) u
    where a.status = 'open' and (a.evaluated_on is null or a.evaluated_on <= on_date)
  ), refreshed as (
    -- only rows that change: an identical rerun of the same day writes nothing and bumps no version
    update public.alert a
    set confidence = n.confidence, value = n.value, urgent = n.urgent, awaits_confirmation = n.awaits_confirmation,
        evaluated_on = on_date
    from next_state n
    where a.id = n.id
      and (a.confidence, a.value, a.urgent, a.awaits_confirmation, a.evaluated_on)
          is distinct from (n.confidence, n.value, n.urgent, n.awaits_confirmation, on_date)
    returning 1
  ), merged as (
    -- F3: the episode's later open rows are never refreshed or granted. They keep waiting while
    -- the head waits (so the head can tell a row that used its chance from one that only follows
    -- it), and stop waiting for good once the head no longer waits or is no longer open. Their
    -- value and confidence stay as they were last refreshed, and their status is left alone: the
    -- weekly report (MR-37) and the same-day sender must dedupe margin_breach alerts by episode,
    -- or take the episode's earliest row.
    update public.alert o
    set awaits_confirmation = false
    from head h
    left join next_state n on n.id = h.id
    where o.tenant_id = tenant and o.kind = 'margin_breach' and o.status = 'open' and o.awaits_confirmation
      and o.location_id = h.location_id and o.menu_item_id = h.menu_item_id
      and o.as_of > h.as_of and o.as_of <= on_date
      and (h.status <> 'open' or not coalesce(n.awaits_confirmation, h.awaits_confirmation))
    returning 1
  )
  insert into public.alert (tenant_id, location_id, kind, menu_item_id, as_of, value, threshold, confidence, urgent, awaits_confirmation,
                            evaluated_on)
  -- as_of is the start of the episode; value and confidence come from the on_date snapshot
  select tenant, e.location_id, 'margin_breach', e.menu_item_id, e.started,
         round(100.0 * s.cost / s.price_net, 4), breach_above, s.confidence,
         -- urgent at insert needs all four: a new breach, started within fresh_days of on_date (R3:
         -- an existing problem goes to the weekly report), a confirmed on_date cost (R1), a fresh
         -- on_date and a top-10 dish
         e.started > on_date - k.fresh_days
           and s.confidence = 'confirmed'
           and on_date > today - k.fresh_days
           and exists (select 1 from top_dish t where t.location_id = e.location_id and t.menu_item_id = e.menu_item_id),
         -- a new breach recorded on an unconfirmed cost on a fresh day waits for its one chance (R2);
         -- an existing one or one first recorded on a stale day (a catch-up) never waits (R3), nor
         -- does one recorded confirmed (its chance is this insert, R4)
         e.started > on_date - k.fresh_days and s.confidence <> 'confirmed' and on_date > today - k.fresh_days,
         on_date
  from episode e
  join public.dish_cost_snapshot s
    on s.tenant_id = tenant and s.location_id = e.location_id and s.menu_item_id = e.menu_item_id and s.date = on_date
  -- a breach already alerted in this episode (even under an earlier start, before a recompute
  -- moved it) is not alerted again
  where not exists (select 1 from public.alert a
                    where a.tenant_id = tenant and a.kind = 'margin_breach' and a.location_id = e.location_id
                      and a.menu_item_id = e.menu_item_id and a.as_of between e.started and on_date)
  on conflict (tenant_id, location_id, menu_item_id, as_of) where kind = 'margin_breach' do nothing;
  get diagnostics breaches = row_count;

  return jumps + breaches;
end
$$;

-- =================================================================================================
-- Part 2. Enums, and what the ERP adds to existing tables (02-data-model section 4.1 and 4.2).
-- A purchase's capture method is purchase_doc.kind, which already says it (cfdi, nota_photo,
-- manual); the API calls nota_photo `photo` (tamal_contracts CaptureMethod). No second column.
create type app.storage_area_kind as enum ('kitchen', 'bar', 'storeroom', 'other');
create type app.stock_movement_kind as enum (
  'opening_balance', 'purchase', 'purchase_reversal', 'sale', 'sale_return', 'production_in', 'production_out',
  'waste', 'count_adjustment', 'manual_adjustment');
create type app.count_status as enum ('open', 'closed');
create type app.purchase_status as enum ('draft', 'confirmed', 'reversed');
create type app.expense_kind as enum ('fixed', 'variable');
create type app.recurring_period as enum ('weekly', 'biweekly', 'monthly');

-- Archive an ingredient; a sub-recipe's output is a prepared ingredient; the supplier to order from.
alter table public.ingredient
  add column is_active boolean not null default true,
  add column is_prepared boolean not null default false,
  add column default_supplier_id uuid,
  add foreign key (tenant_id, default_supplier_id) references public.supplier (tenant_id, id) on delete restrict;
create index ingredient_default_supplier_idx on public.ingredient (tenant_id, default_supplier_id);

-- "caja = 12 pza" is already a row here; this marks the one the order list suggests (one per ingredient).
alter table public.unit_conversion add column is_default_purchase_unit boolean not null default false;
create unique index unit_conversion_default_purchase_key on public.unit_conversion (tenant_id, ingredient_id)
  where is_default_purchase_unit;

-- What the order list needs to know about a supplier. delivery_days: ISO weekdays, as location.closed_weekdays.
alter table public.supplier
  add column contact_name text,
  add column phone text,
  add column delivery_days smallint[] not null default '{}',
  add column notes text,
  add column is_active boolean not null default true,
  add constraint supplier_delivery_days_iso check (app.is_closed_weekdays(delivery_days));
select app.add_text_checks('public.supplier');

-- A purchase belongs to a location and starts as a draft (captured, not yet stock). A reversal is a
-- new purchase that points at the one it undoes. location_id stays nullable for the purchases
-- imported before Tamal, and the table stays class T until the multi-branch epic.
alter table public.purchase_doc
  add column location_id uuid,
  add column status app.purchase_status not null default 'confirmed',
  add column document_date date,
  add column received_at timestamptz,
  add column tax bigint check (tax >= 0),
  add column created_by uuid,
  add column confirmed_by uuid,
  add column confirmed_at timestamptz,
  add column reverses_purchase_id uuid,
  add column note text check (char_length(note) <= 500),
  alter column supplier_id drop not null,
  add constraint purchase_doc_supplier_unless_draft check (status = 'draft' or supplier_id is not null),
  add foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  add foreign key (tenant_id, reverses_purchase_id) references public.purchase_doc (tenant_id, id) on delete restrict;
create index purchase_doc_location_idx on public.purchase_doc (tenant_id, location_id, document_date);
create unique index purchase_doc_reversed_once_key on public.purchase_doc (tenant_id, reverses_purchase_id);
select app.tag('public.purchase_doc', 'unit=centavos', array['tax']);
select app.add_text_checks('public.purchase_doc');

-- Stock in the base unit, the line's total, and how sure the capture is of the ingredient.
alter table public.purchase_line
  add column qty_base numeric(18, 6),
  add column line_total bigint check (line_total >= 0),
  add column match text;
update public.purchase_line set match = case when ingredient_id is null then 'unmatched' else 'matched' end;
alter table public.purchase_line
  alter column match set not null,
  alter column match set default 'unmatched',
  add constraint purchase_line_match_known check (match in ('matched', 'suggested', 'unmatched'));
select app.tag('public.purchase_line', 'unit=quantity', array['qty_base']);
select app.tag('public.purchase_line', 'unit=centavos', array['line_total']);
comment on column public.purchase_line.match is 'matched | suggested | unmatched (purchase_line_match_known; tamal_contracts LineMatch)';
select app.add_text_checks('public.purchase_line');

-- =================================================================================================
-- Part 3. Inventory: where things are kept, the stock ledger and what it adds up to, counts,
-- waste and production (section 4.3). All class L, read with inventory.read; the expected
-- quantities of a count only with inventory.write, so the kitchen counts blind.

create table public.storage_area (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  name text not null check (char_length(name) <= 80),
  kind app.storage_area_kind not null default 'other',
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id, name),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
select app.finish_table('public.storage_area', 'location', 'location_id');
select app.require_permission('public.storage_area', 'inventory.read');

-- An ingredient at a location: where it is kept and its order levels.
create table public.ingredient_location (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  ingredient_id uuid not null,
  location_id uuid not null,
  storage_area_id uuid,
  min_qty numeric(18, 6) check (min_qty >= 0),
  max_qty numeric(18, 6) check (max_qty >= 0),
  tolerance_pct numeric(7, 4) check (tolerance_pct between 0 and 100),
  shelf_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, ingredient_id, location_id),
  constraint ingredient_location_levels check (max_qty is null or min_qty is null or max_qty >= min_qty),
  foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete restrict,
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, storage_area_id) references public.storage_area (tenant_id, id) on delete restrict
);
create index ingredient_location_location_idx on public.ingredient_location (tenant_id, location_id);
create index ingredient_location_storage_area_idx on public.ingredient_location (tenant_id, storage_area_id);
select app.tag('public.ingredient_location', 'unit=quantity', array['min_qty', 'max_qty']);
select app.tag('public.ingredient_location', 'unit=percent_points', array['tolerance_pct']);
select app.finish_table('public.ingredient_location', 'location', 'location_id');
select app.require_permission('public.ingredient_location', 'inventory.read');

-- The stock ledger (T9). Append-only: a mistake is fixed with another row. Stock on hand is its sum.
-- `source_type`/`source_id`/`source_line_id` say what wrote the row (tamal_contracts
-- MovementSource): replaying the same sale line, purchase line or count line adds nothing.
create table public.stock_movement (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  ingredient_id uuid not null,
  kind app.stock_movement_kind not null,
  qty_delta numeric(18, 6) not null,
  unit_cost numeric(20, 6) check (unit_cost >= 0),
  value bigint,
  occurred_at timestamptz not null,
  business_date date not null,
  source_type text not null
    check (source_type in ('order_line', 'purchase', 'production', 'waste', 'stock_count', 'adjustment')),
  source_id uuid not null,
  source_line_id uuid,
  created_by uuid,
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, source_type, source_line_id, kind, ingredient_id),
  -- what comes in is positive, what goes out negative; an adjustment either way
  constraint stock_movement_sign check (case
    when kind in ('opening_balance', 'purchase', 'sale_return', 'production_in') then qty_delta > 0
    when kind in ('purchase_reversal', 'sale', 'production_out', 'waste') then qty_delta < 0
    else qty_delta <> 0 end),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete restrict
);
create index stock_movement_ingredient_idx on public.stock_movement (tenant_id, location_id, ingredient_id, occurred_at);
create index stock_movement_source_idx on public.stock_movement (tenant_id, source_type, source_id);
create index stock_movement_ingredient_fk_idx on public.stock_movement (tenant_id, ingredient_id);
select app.tag('public.stock_movement', 'unit=quantity', array['qty_delta']);
select app.tag('public.stock_movement', 'unit=pesos_per_base_unit', array['unit_cost']);
select app.tag('public.stock_movement', 'unit=centavos', array['value']);
comment on column public.stock_movement.source_type is
  'order_line | purchase | production | waste | stock_count | adjustment (tamal_contracts MovementSource)';
select app.finish_table('public.stock_movement', 'location', 'location_id');
select app.require_permission('public.stock_movement', 'inventory.read');
create trigger no_row_mutation before update or delete on public.stock_movement
  for each row execute function app.block_mutation();
create trigger no_truncate before truncate on public.stock_movement
  for each statement execute function app.block_mutation();
revoke all on public.stock_movement from service_role;
grant select, insert on public.stock_movement to service_role;

-- Stock on hand per ingredient and location: the ledger's sum, kept by the trigger below. Only
-- last_counted_at is the backend's to write.
create table public.stock_level (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  ingredient_id uuid not null,
  on_hand numeric(18, 6) not null default 0,
  last_counted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id, ingredient_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete restrict
);
create index stock_level_ingredient_idx on public.stock_level (tenant_id, ingredient_id);
select app.tag('public.stock_level', 'unit=quantity', array['on_hand']);
select app.finish_table('public.stock_level', 'location', 'location_id');
select app.require_permission('public.stock_level', 'inventory.read');
revoke all on public.stock_level from service_role;
grant select, update (last_counted_at) on public.stock_level to service_role;

-- A definer, because no writer may touch stock_level.on_hand directly. One upsert per movement:
-- the row lock serialises two movements of the same ingredient.
create function app.stock_level_add() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.stock_level as l (tenant_id, location_id, ingredient_id, on_hand)
  values (new.tenant_id, new.location_id, new.ingredient_id, new.qty_delta)
  on conflict (tenant_id, location_id, ingredient_id)
  do update set on_hand = l.on_hand + excluded.on_hand, version = l.version + 1;
  return null;
end
$$;
revoke all on function app.stock_level_add() from public, anon, authenticated;
create trigger stock_level_add after insert on public.stock_movement
  for each row execute function app.stock_level_add();

-- A physical count of some storage areas of a location.
create table public.stock_count (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  storage_area_ids uuid[] not null default '{}',
  status app.count_status not null default 'open',
  started_at timestamptz not null default now(),
  started_by uuid not null,
  closed_at timestamptz,
  closed_by uuid,
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id, id),
  constraint stock_count_closed check ((status = 'closed') = (closed_at is not null)),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index stock_count_location_idx on public.stock_count (tenant_id, location_id, started_at);
select app.finish_table('public.stock_count', 'location', 'location_id');
select app.require_permission('public.stock_count', 'inventory.read');

-- What was counted. `entries` are the quantities as typed (tamal_contracts.inventory.QtyInUnit),
-- merged by the API so a phone that lost wifi in the walk-in can send them again (T6).
create table public.stock_count_line (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  count_id uuid not null,
  ingredient_id uuid not null,
  storage_area_id uuid,
  counted_qty numeric(18, 6) check (counted_qty >= 0),
  entries jsonb not null default '[]',
  counted_by uuid,
  counted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id, id),
  unique (tenant_id, count_id, ingredient_id),
  constraint stock_count_line_entries_array check (jsonb_typeof(entries) = 'array'),
  -- the line is in its count's location
  foreign key (tenant_id, location_id, count_id) references public.stock_count (tenant_id, location_id, id) on delete restrict,
  foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete restrict,
  foreign key (tenant_id, storage_area_id) references public.storage_area (tenant_id, id) on delete restrict
);
create index stock_count_line_ingredient_idx on public.stock_count_line (tenant_id, ingredient_id);
create index stock_count_line_storage_area_idx on public.stock_count_line (tenant_id, storage_area_id);
select app.tag('public.stock_count_line', 'unit=quantity', array['counted_qty']);
select app.tag('public.stock_count_line', 'shape=list of tamal_contracts.inventory.QtyInUnit', array['entries']);
select app.finish_table('public.stock_count_line', 'location', 'location_id');
select app.require_permission('public.stock_count_line', 'inventory.read');

-- What the count expects, apart from the line: RLS filters rows, not columns, and the kitchen
-- holds inventory.read and inventory.count. expected_qty is frozen when the count starts,
-- unit_cost when it closes.
create table public.stock_count_expected (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  count_line_id uuid not null,
  expected_qty numeric(18, 6) not null,
  unit_cost numeric(20, 6) check (unit_cost >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, count_line_id),
  foreign key (tenant_id, location_id, count_line_id)
    references public.stock_count_line (tenant_id, location_id, id) on delete restrict
);
select app.tag('public.stock_count_expected', 'unit=quantity', array['expected_qty']);
select app.tag('public.stock_count_expected', 'unit=pesos_per_base_unit', array['unit_cost']);
select app.finish_table('public.stock_count_expected', 'location', 'location_id');
select app.require_permission('public.stock_count_expected', 'inventory.write');

-- A variance alert names its count.
alter table public.alert
  add foreign key (tenant_id, stock_count_id) references public.stock_count (tenant_id, id) on delete restrict;
create index alert_stock_count_idx on public.alert (tenant_id, stock_count_id);

-- Waste of an ingredient or a dish, from the back office, the POS, or a voided line. One foreign
-- key per subject, as on alert. Its stock movements point back at it (source_type waste).
create table public.waste_entry (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  ingredient_id uuid,
  menu_item_id uuid,
  qty numeric(18, 6) not null check (qty > 0),
  unit text not null check (char_length(unit) <= 20),
  reason_code text not null check (reason_code ~ '^[a-z0-9_]{1,60}$'),
  note text check (char_length(note) <= 500),
  photo_file_id uuid,
  value bigint check (value >= 0),
  occurred_at timestamptz not null,
  business_date date not null,
  created_by uuid,
  source text not null default 'erp' check (source in ('erp', 'pos', 'void')),
  order_line_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint waste_entry_one_subject check (num_nonnulls(ingredient_id, menu_item_id) = 1),
  constraint waste_entry_void_line check ((source = 'void') = (order_line_id is not null)),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete restrict,
  foreign key (tenant_id, menu_item_id) references public.menu_item (tenant_id, id) on delete restrict,
  foreign key (tenant_id, photo_file_id) references public.raw_file (tenant_id, id) on delete restrict,
  foreign key (tenant_id, order_line_id) references public.pos_order_line (tenant_id, id) on delete restrict
);
create index waste_entry_location_idx on public.waste_entry (tenant_id, location_id, business_date);
create index waste_entry_ingredient_idx on public.waste_entry (tenant_id, ingredient_id);
create index waste_entry_menu_item_idx on public.waste_entry (tenant_id, menu_item_id);
create index waste_entry_photo_idx on public.waste_entry (tenant_id, photo_file_id);
create unique index waste_entry_order_line_key on public.waste_entry (tenant_id, order_line_id);
select app.tag('public.waste_entry', 'unit=quantity', array['qty']);
select app.tag('public.waste_entry', 'unit=centavos', array['value']);
comment on column public.waste_entry.source is 'erp | pos | void (tamal_contracts WasteSource)';
select app.finish_table('public.waste_entry', 'location', 'location_id');
select app.require_permission('public.waste_entry', 'inventory.read');

-- A batch of a sub-recipe made in the kitchen: its output is a prepared ingredient.
create table public.production_batch (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  recipe_id uuid not null,
  ingredient_id uuid not null,
  produced_qty numeric(18, 6) not null check (produced_qty > 0),
  expected_qty numeric(18, 6) not null check (expected_qty > 0),
  unit_cost numeric(20, 6) check (unit_cost >= 0),
  produced_at timestamptz not null,
  created_by uuid not null,
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, recipe_id) references public.recipe (tenant_id, id) on delete restrict,
  foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete restrict
);
create index production_batch_location_idx on public.production_batch (tenant_id, location_id, produced_at);
create index production_batch_recipe_idx on public.production_batch (tenant_id, recipe_id);
create index production_batch_ingredient_idx on public.production_batch (tenant_id, ingredient_id);
select app.tag('public.production_batch', 'unit=quantity', array['produced_qty', 'expected_qty']);
select app.tag('public.production_batch', 'unit=pesos_per_base_unit', array['unit_cost']);
select app.finish_table('public.production_batch', 'location', 'location_id');
select app.require_permission('public.production_batch', 'inventory.read');

-- =================================================================================================
-- Part 4. Finance: expenses, fixed costs spread per day, payroll as an amount per period, and the
-- monthly cap on photo captures (section 4.3). Expenses, fixed costs and payroll are read only
-- with finance.read, which a PIN session never holds (section 3.4).

-- Categories are setup: the cashier picks one for a cash out (pos_cash_movement.expense_category_id).
create table public.expense_category (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  name text not null check (char_length(name) <= 80),
  kind app.expense_kind not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, name)
);
select app.finish_table('public.expense_category', 'tenant');

create table public.expense (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  category_id uuid not null,
  amount bigint not null check (amount > 0),
  business_date date not null,
  payment_method app.payment_method not null default 'cash',
  description text check (char_length(description) <= 500),
  supplier_id uuid,
  receipt_file_id uuid,
  cash_movement_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  -- a cash out of the drawer is one expense
  unique (tenant_id, cash_movement_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, category_id) references public.expense_category (tenant_id, id) on delete restrict,
  foreign key (tenant_id, supplier_id) references public.supplier (tenant_id, id) on delete restrict,
  foreign key (tenant_id, receipt_file_id) references public.raw_file (tenant_id, id) on delete restrict,
  foreign key (tenant_id, cash_movement_id) references public.pos_cash_movement (tenant_id, id) on delete restrict
);
create index expense_location_idx on public.expense (tenant_id, location_id, business_date);
create index expense_category_idx on public.expense (tenant_id, category_id);
create index expense_supplier_idx on public.expense (tenant_id, supplier_id);
create index expense_receipt_idx on public.expense (tenant_id, receipt_file_id);
select app.tag('public.expense', 'unit=centavos', array['amount']);
select app.finish_table('public.expense', 'location', 'location_id');
select app.require_permission('public.expense', 'finance.read');

create table public.recurring_expense (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  category_id uuid not null,
  name text not null check (char_length(name) <= 80),
  amount bigint not null check (amount > 0),
  period app.recurring_period not null,
  proration text not null default 'open_days' check (proration in ('open_days', 'calendar_days')),
  starts_on date not null,
  ends_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint recurring_expense_dates check (ends_on is null or ends_on >= starts_on),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, category_id) references public.expense_category (tenant_id, id) on delete restrict
);
create index recurring_expense_location_idx on public.recurring_expense (tenant_id, location_id, starts_on);
create index recurring_expense_category_idx on public.recurring_expense (tenant_id, category_id);
select app.tag('public.recurring_expense', 'unit=centavos', array['amount']);
comment on column public.recurring_expense.proration is 'open_days | calendar_days (tamal_contracts Proration)';
select app.finish_table('public.recurring_expense', 'location', 'location_id');
select app.require_permission('public.recurring_expense', 'finance.read');

create table public.payroll_entry (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  period_start date not null,
  period_end date not null,
  amount bigint not null check (amount > 0),
  area text check (area in ('kitchen', 'floor', 'bar', 'admin')),
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint payroll_entry_period check (period_end >= period_start),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index payroll_entry_location_idx on public.payroll_entry (tenant_id, location_id, period_start);
select app.tag('public.payroll_entry', 'unit=centavos', array['amount']);
comment on column public.payroll_entry.area is 'kitchen | floor | bar | admin (tamal_contracts PayrollArea)';
select app.finish_table('public.payroll_entry', 'location', 'location_id');
select app.require_permission('public.payroll_entry', 'finance.read');

-- Photo captures used per month, against the plan's cap (T10). The backend's alone.
create table public.capture_usage (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  period char(7) not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  kind text not null check (kind ~ '^[a-z0-9_]{1,60}$'),
  used int not null default 0 check (used >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, period, kind)
);
select app.finish_table('public.capture_usage', 'backend');
