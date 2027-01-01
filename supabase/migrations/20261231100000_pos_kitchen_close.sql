-- #1837 (proposed, recommended default "ultima-llamada"): the kitchen's last call and its
-- close, for the whole location (docs/tamal/03-api-contract.md section 5.18).
--
-- 1. public.pos_kitchen_state: one row per location, the kitchen mark that stands. `state` is 'open',
--    'last_call' or 'closed'; `minutes` only for a last call (1 to 120); `changed_at` the mark's own clock (the
--    device's estimate of the server's); `changed_by` who (the PIN session's person or the manager); `ends_at` the
--    start of the location's next business day after `changed_at` (app.sold_out_ends_at, the boundary the corte
--    and an agotado "Por hoy" use), when the mark ends by itself. No row: open, nobody ever changed it. Nothing
--    rewrites the row at the closing time or the boundary: every reader works out what holds now from the mark and
--    the server's clock (tamal_pos_core.kitchen.kitchen_status). Class L, no permission of its own (the POS reads
--    it through the API as the service role, like the menu and the floor); service_role has neither TRUNCATE nor
--    TRIGGER on it, as every POS table (TM-311).
-- 2. app.pos_set_kitchen_state: a device's mark for its own location. The person (`p_by`) must hold
--    `pos.sold_out` at the location (else 42501, as app.pos_set_item_availability); a clock more than 5 minutes
--    ahead of the server's is refused (22023), never moved. The order of tamal_pos_core.kitchen.kitchen_mark_stands:
--    the latest clock stands; at an equal clock closed > last_call > open, then the greater person as text (none
--    is the empty text), then the fewer minutes; so any number of devices in any order of arrival end the same
--    (shared vectors packages/api-contracts/vectors/kitchen_state.json, run against it by a db test). The row is
--    locked; each applied change writes one audit row (who, which way, the PIN session, the state, minutes and
--    end); a repeat or a mark that loses writes none and answers `applied` true or false with what stands.
-- 3. app.sync_flags() gains 'kitchen_closed_sent' (tamal_contracts.pos.SyncFlag), and app.order_event_kind gains
--    'kitchen_closed_allowed', last (after #1817's picked_up, from 20261230010000_pos_order_picked_up.sql), where
--    tamal_contracts.pos.OrderEventKind has it.
-- 4. app.pos_push_context also answers the location's kitchen mark (one row of kind 'kitchen', its value the mark
--    as JSON, or none) and each station of the location with its kind (rows of kind 'station'), so the push flags a
--    kitchen dish sent while the kitchen reads closed by the server's clock (kitchen_closed_sent) and lets a bar's
--    dish through. An API that does not know the kinds yet skips them (TM-922).
--
-- app.pos_push_context is based on main's newest definition (#1830's
-- 20261229050000_pos_push_context_joined_tables.sql) and keeps its 'joined_table' rows.

create table public.pos_kitchen_state (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  state text not null check (state in ('open', 'last_call', 'closed')),
  minutes int check ((state = 'last_call') = (minutes is not null) and (minutes is null or minutes between 1 and 120)),
  changed_at timestamptz not null,
  changed_by uuid,
  ends_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, changed_by) references public.staff (tenant_id, id) on delete restrict
);
create index pos_kitchen_state_changed_by_idx on public.pos_kitchen_state (tenant_id, changed_by);
select app.finish_table('public.pos_kitchen_state', 'location', 'location_id');
revoke truncate, trigger on public.pos_kitchen_state from service_role;

-- The flag goes at the end of the function's current list, built from that list so every flag an
-- earlier migration added (main's held_on_closed_bill, 20261230192170_pos_held_on_closed_bill.sql,
-- and any other branch's, whatever order they land in) stays. test_sync_flags_db.py checks it.
do $flags$
declare
  cur constant text[] := app.sync_flags();
begin
  if 'kitchen_closed_sent' = any (cur) then
    raise exception 'sync_flags: kitchen_closed_sent is already there';
  end if;
  execute format($f$create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $body$
  select array[%s]
$body$$f$,
    (select string_agg(quote_literal(f), ', ' order by n)
     from unnest(cur || 'kitchen_closed_sent'::text) with ordinality u(f, n)));
end
$flags$;

alter type app.order_event_kind add value if not exists 'kitchen_closed_allowed';

create function app.pos_set_kitchen_state(
  p_device_id uuid, p_state text, p_minutes int, p_changed_at timestamptz, p_by uuid,
  p_via text default null, p_pin_session_id uuid default null,
  out state text, out changed_at timestamptz, out minutes int, out by uuid, out ends_at timestamptz,
  out applied boolean
)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t uuid;
  loc uuid;
  held public.pos_kitchen_state;
  in_rank int;
  held_rank int;
  in_by text;
  held_by text;
  ends timestamptz;
begin
  if p_state is null or p_state not in ('open', 'last_call', 'closed') then
    raise exception 'state % is not open, last_call or closed', p_state using errcode = '22023';
  end if;
  if (p_state = 'last_call') <> (p_minutes is not null) or (p_minutes is not null and p_minutes not between 1 and 120) then
    raise exception 'minutes % go with last_call only, from 1 to 120', p_minutes using errcode = '22023';
  end if;
  if p_via is not null and p_via not in ('manager_pin', 'pin_session') then
    raise exception 'via % is not manager_pin or pin_session', p_via using errcode = '22023';
  end if;
  if p_changed_at is null then
    raise exception 'changed_at is missing' using errcode = '22023';
  end if;
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if not exists (
    select 1 from public.staff s
    where s.tenant_id = t and s.id = p_by and s.is_active and s.pos_role is not null
      and 'pos.sold_out' = any (app.role_permissions(s.pos_role::text))
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
  ) then
    raise exception 'staff % may not change the kitchen of this location', p_by using errcode = '42501';
  end if;
  -- A clock ahead of the server's is refused, never moved: a proof for a far instant would otherwise
  -- beat each later mark.
  if p_changed_at > now() + interval '5 minutes' then
    raise exception 'changed_at % is ahead of the server clock', p_changed_at using errcode = '22023';
  end if;

  select app.sold_out_ends_at(p_changed_at, l.timezone, l.business_day_cutoff) into ends
  from public.location l where l.tenant_id = t and l.id = loc;

  select * into held from public.pos_kitchen_state k
  where k.tenant_id = t and k.location_id = loc
  for update;
  if not found then
    insert into public.pos_kitchen_state (tenant_id, location_id, state, minutes, changed_at, changed_by, ends_at)
    values (t, loc, p_state, p_minutes, p_changed_at, p_by, ends)
    on conflict (tenant_id, location_id) do nothing;
    if not found then -- another device's first mark came in between: compare with it
      select * into held from public.pos_kitchen_state k
      where k.tenant_id = t and k.location_id = loc
      for update;
    end if;
  end if;

  if held.id is not null then
    -- The order of tamal_pos_core.kitchen._order: the clock, the state, the person, then the fewer minutes.
    in_rank := case p_state when 'open' then 0 when 'last_call' then 1 else 2 end;
    held_rank := case held.state when 'open' then 0 when 'last_call' then 1 else 2 end;
    in_by := coalesce(p_by::text, '');
    held_by := coalesce(held.changed_by::text, '');
    if p_changed_at < held.changed_at
       or (p_changed_at = held.changed_at
           and (in_rank < held_rank
                or (in_rank = held_rank
                    and (in_by collate "C" < held_by collate "C"
                         or (in_by = held_by and coalesce(p_minutes, 0) > coalesce(held.minutes, 0)))))) then
      state := held.state;
      changed_at := held.changed_at;
      minutes := held.minutes;
      "by" := held.changed_by;
      ends_at := held.ends_at;
      applied := false;
      return;
    end if;
    if p_changed_at = held.changed_at and in_rank = held_rank and in_by = held_by
       and p_minutes is not distinct from held.minutes then
      state := held.state; -- sent twice: nothing to write
      changed_at := held.changed_at;
      minutes := held.minutes;
      "by" := held.changed_by;
      ends_at := held.ends_at;
      applied := true;
      return;
    end if;
    update public.pos_kitchen_state k
    set state = p_state, minutes = p_minutes, changed_at = p_changed_at, changed_by = p_by, ends_at = ends
    where k.id = held.id;
  end if;

  insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (t, 'system', 'pos', 'location.kitchen_state_set', 'location', loc,
          case when held.id is null then null
               else jsonb_build_object('state', held.state, 'minutes', held.minutes, 'changed_at', held.changed_at,
                                       'by', held.changed_by, 'ends_at', held.ends_at) end,
          jsonb_build_object('state', p_state, 'minutes', p_minutes, 'changed_at', p_changed_at, 'by', p_by,
                             'ends_at', ends, 'device_id', p_device_id, 'via', p_via,
                             'pin_session_id', p_pin_session_id));
  state := p_state;
  changed_at := p_changed_at;
  minutes := p_minutes;
  "by" := p_by;
  ends_at := ends;
  applied := true;
end
$$;

revoke all on function app.pos_set_kitchen_state(uuid, text, int, timestamptz, uuid, text, uuid) from public;
grant execute on function app.pos_set_kitchen_state(uuid, text, int, timestamptz, uuid, text, uuid) to service_role;

-- As 20261229050000_pos_push_context_joined_tables.sql, plus the 'kitchen' and 'station' rows at the end.
create or replace function app.pos_push_context(
  p_device_id uuid, p_menu_items uuid[], p_from timestamptz, p_to timestamptz
) returns table (kind text, id uuid, value text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select 'menu_item', i.id, null::text
    from public.menu_item i
    where i.tenant_id = t and i.id = any (p_menu_items) and i.is_active and i.kind <> 'modifier'
      and (i.location_id is null or i.location_id = loc)
    union all
    select 'staff', s.id, s.pos_role::text
    from public.staff s
    where s.tenant_id = t and s.is_active and s.pos_role is not null
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
    union all
    select 'former_staff', s.id, s.pos_role::text
    from public.staff s
    where s.tenant_id = t and not s.is_active and s.pos_role is not null
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
    union all
    select 'pin', s.id, encode(s.pin_key_sealed, 'base64')
    from public.staff s
    where s.tenant_id = t and s.is_active and s.pos_role is not null and s.pin_key_sealed is not null
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
    union all
    select 'pin_session', ps.id, app.pos_pin_session_document(t, ps.id)::text
    from public.pos_pin_session ps
    where ps.tenant_id = t and ps.device_id = p_device_id
      and ps.started_at >= p_from and ps.started_at <= p_to
    union all
    select 'table', dt.id, null::text
    from public.dining_table dt
    where dt.tenant_id = t and dt.location_id = loc
    union all
    -- #1626: the instant as ISO 8601 with its offset, whatever the session's time zone.
    select 'sold_out', ml.menu_item_id, to_jsonb(ml.availability_changed_at) #>> '{}'
    from public.menu_item_location ml
    where ml.tenant_id = t and ml.location_id = loc and ml.menu_item_id = any (p_menu_items)
      and not ml.is_available
    union all
    -- #1728: when a mark "Por hoy" of those ends by itself.
    select 'sold_out_until', ml.menu_item_id, to_jsonb(ml.sold_out_until) #>> '{}'
    from public.menu_item_location ml
    where ml.tenant_id = t and ml.location_id = loc and ml.menu_item_id = any (p_menu_items)
      and not ml.is_available and ml.sold_out_until is not null
    union all
    -- TM-1830: a table a bill joined away was on, while the open bill its chain of joins ends at is on
    -- another table (a chain is followed at most 20 joins; one that never ends takes nothing).
    select 'joined_table', j.table_id, j.value
    from (
      with recursive chain (table_id, cancelled_at, gone_id, at_id, depth) as (
        select g.table_id, g.cancelled_at, g.id, g.merged_into_order_id, 1
        from public.pos_order g
        where g.tenant_id = t and g.location_id = loc and g.table_id is not null
          and g.cancelled_at is not null and g.merged_into_order_id is not null
        union all
        select c.table_id, c.cancelled_at, c.gone_id, n.merged_into_order_id, c.depth + 1
        from chain c
        join public.pos_order n on n.tenant_id = t and n.id = c.at_id
        where n.merged_into_order_id is not null and c.depth < 20
      )
      select distinct on (c.table_id) c.table_id,
             host.id::text || ' ' || (to_jsonb(c.cancelled_at) #>> '{}') as value
      from chain c
      join public.pos_order host on host.tenant_id = t and host.id = c.at_id
      where host.merged_into_order_id is null and host.status = 'open'
        and host.table_id is distinct from c.table_id
      order by c.table_id, c.cancelled_at, c.gone_id
    ) j
    union all
    -- #1837: the location's kitchen mark, its instants as ISO 8601 with their offsets.
    select 'kitchen', k.id,
           jsonb_build_object('state', k.state, 'minutes', k.minutes, 'changed_at', k.changed_at,
                              'by', k.changed_by, 'ends_at', k.ends_at)::text
    from public.pos_kitchen_state k
    where k.tenant_id = t and k.location_id = loc
    union all
    -- #1837: every station of the location with its kind (archived ones too: a dish sent to one still went
    -- there); a station not answered counts as a kitchen.
    select 'station', s.id, s.kind::text
    from public.prep_station s
    where s.tenant_id = t and s.location_id = loc;
end
$$;
