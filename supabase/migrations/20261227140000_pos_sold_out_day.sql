-- #1728 (proposed, recommended default "agotado-por-hoy", waiter loop r32; contract v0.168.0): a dish
-- marked agotado "Por hoy" is for sale again by itself at the start of the location's next business day.
--
-- 1. Two columns of menu_item_location: `sold_out_until`, the instant a mark "Por hoy" ends (the start of
--    the business day after the one of its `availability_changed_at`: the location's `business_day_cutoff`
--    in its time zone, the boundary the corte and app.business_today use); null while the dish is for sale
--    and for a mark "Hasta que lo quite" or one of the back office. `sold_out_by`, who marked it (null from
--    the back office). Nothing rewrites a row at the boundary and no job runs at night: a reader compares
--    `sold_out_until` with the server's clock (tamal_pos_core.availability.shown_available; the API's sync
--    documents read it with app.now, the test clock hook, else now()).
-- 2. app.sold_out_ends_at: the rule of tamal_pos_core.availability.sold_out_ends_at (shared vectors
--    packages/pos-core/tests/vectors/sold_out_day.json, run against this function by a db test).
-- 3. app.stamp_item_availability: a change of the value by anyone but app.pos_set_item_availability (the
--    back office) also clears both columns, so a back office mark lasts until someone puts the dish back.
-- 4. app.pos_set_item_availability gains `p_until` ('day_end', the default and what an older API sends,
--    or 'removed'), and #1671's `p_via` ('manager_pin' or 'pin_session') and `p_pin_session_id`, and
--    answers `sold_out_until` and `sold_out_by` too. At an equal clock sold out still wins, then
--    "Hasta que lo quite" over "Por hoy", then the greater person, so any order of arrival ends the same
--    (tamal_pos_core.availability.mark_stands). The audit row now says which way the mark came, `until`
--    and `ends_at`, and a change of `until` alone writes one. The old five-argument function is dropped
--    (the new one answers more columns); its five-argument calls resolve to the new one's defaults.
-- 5. app.pos_push_context also answers, of the dishes held agotado, those whose mark ends by itself with
--    that instant (rows of kind 'sold_out_until'), so a dish sent once the mark ended raises no
--    sold_out_sent. An API that does not know the kind yet skips it (TM-922).

alter table public.menu_item_location
  add column sold_out_until timestamptz,
  add column sold_out_by uuid,
  add constraint menu_item_location_sold_out_by_fkey
    -- a person removed leaves the mark standing, naming nobody (the audit row keeps who it was)
    foreign key (tenant_id, sold_out_by) references public.staff (tenant_id, id)
      on delete set null (sold_out_by);

create function app.sold_out_ends_at(p_at timestamptz, p_timezone text, p_cutoff time)
returns timestamptz
language sql immutable set search_path = ''
as $$
  select ((case when (p_at at time zone p_timezone)::time < p_cutoff
                then (p_at at time zone p_timezone)::date
                else (p_at at time zone p_timezone)::date + 1 end) + p_cutoff) at time zone p_timezone
$$;

revoke all on function app.sold_out_ends_at(timestamptz, text, time) from public;
grant execute on function app.sold_out_ends_at(timestamptz, text, time) to service_role, authenticated;

-- As 20261220100000_pos_item_availability.sql, plus the two columns cleared on a change of the value.
create or replace function app.stamp_item_availability() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.is_available is false and new.availability_changed_at is null then
      new.availability_changed_at := now();
    end if;
  elsif new.is_available is distinct from old.is_available then
    -- Always after the clock that stands (a device's may be up to 5 minutes ahead), so a back
    -- office change is never older than the mark it undoes and that mark's proof cannot be replayed.
    new.availability_changed_at :=
      greatest(now(), coalesce(old.availability_changed_at + interval '1 microsecond', now()));
    -- #1728: whoever changed the value without saying more (the back office) keeps the mark until
    -- someone puts the dish back; app.pos_set_item_availability writes its own right after.
    new.sold_out_until := null;
    new.sold_out_by := null;
  end if;
  return new;
end
$$;

drop function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid);

create function app.pos_set_item_availability(
  p_device_id uuid, p_item_id uuid, p_available boolean, p_changed_at timestamptz,
  p_authorized_by uuid, p_until text default 'day_end', p_via text default null,
  p_pin_session_id uuid default null,
  out is_available boolean, out changed_at timestamptz, out applied boolean,
  out sold_out_until timestamptz, out sold_out_by uuid
)
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  tz text;
  cutoff time;
  held public.menu_item_location;
  at_ timestamptz;
  was boolean;
  held_kind int;
  in_kind int;
  held_by text;
  in_by text;
  ends timestamptz;
  by_ uuid;
begin
  if p_until is null or p_until not in ('day_end', 'removed') then
    raise exception 'until % is not day_end or removed', p_until using errcode = '22023';
  end if;
  if p_via is not null and p_via not in ('manager_pin', 'pin_session') then
    raise exception 'via % is not manager_pin or pin_session', p_via using errcode = '22023';
  end if;
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if not exists (
    select 1 from public.staff s
    where s.tenant_id = t and s.id = p_authorized_by and s.is_active and s.pos_role is not null
      and 'pos.sold_out' = any (app.role_permissions(s.pos_role::text))
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
  ) then
    raise exception 'staff % may not mark a dish at this location', p_authorized_by using errcode = '42501';
  end if;
  perform 1 from public.menu_item i
  where i.tenant_id = t and i.id = p_item_id and i.is_active and i.kind <> 'modifier'
    and (i.location_id is null or i.location_id = loc)
  for no key update;
  if not found then
    raise exception 'menu item % is not sold at this location', p_item_id using errcode = 'P0002';
  end if;

  -- A clock ahead of the server's is refused, never moved: a proof for a far date would
  -- otherwise be held at "now + 5 minutes" on every resend and beat each later mark.
  if p_changed_at > now() + interval '5 minutes' then
    raise exception 'changed_at % is ahead of the server clock', p_changed_at using errcode = '22023';
  end if;
  at_ := p_changed_at;
  select * into held from public.menu_item_location l
  where l.tenant_id = t and l.menu_item_id = p_item_id and l.location_id = loc
  for update;
  was := coalesce(held.is_available, true);
  -- The order of tamal_pos_core.availability.mark_stands: the clock, then back (0) < "Por hoy" (1)
  -- < "Hasta que lo quite" (2), then who marked it (a back mark names nobody). A held mark with no
  -- end lasts until put back (the back office's, and every mark before #1728).
  held_kind := case when was then 0 when held.sold_out_until is null then 2 else 1 end;
  in_kind := case when p_available then 0 when p_until = 'removed' then 2 else 1 end;
  held_by := case when was then '' else coalesce(held.sold_out_by::text, '') end;
  in_by := case when p_available then '' else coalesce(p_authorized_by::text, '') end;
  if held.availability_changed_at is not null
     and (at_ < held.availability_changed_at
          or (at_ = held.availability_changed_at
              and (in_kind < held_kind
                   or (in_kind = held_kind and in_by collate "C" < held_by collate "C")))) then
    is_available := was;
    changed_at := held.availability_changed_at;
    applied := false;
    sold_out_until := case when was then null else held.sold_out_until end;
    sold_out_by := case when was then null else held.sold_out_by end;
    return;
  end if;
  if held.availability_changed_at = at_ and in_kind = held_kind and in_by = held_by then
    is_available := was; -- sent twice: nothing to write, so no new version in every device's pull
    changed_at := at_;
    applied := true;
    sold_out_until := case when was then null else held.sold_out_until end;
    sold_out_by := case when was then null else held.sold_out_by end;
    return;
  end if;

  if not p_available and p_until = 'day_end' then
    select app.sold_out_ends_at(at_, l.timezone, l.business_day_cutoff) into ends
    from public.location l where l.tenant_id = t and l.id = loc;
  end if;
  by_ := case when p_available then null else p_authorized_by end;
  -- The trigger stamps a change of the value at the server's clock (and clears the two columns);
  -- the second write puts the device's own clock and the mark's end and person over it (the value
  -- is unchanged then, so nothing stamps it again).
  insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available)
  values (t, loc, p_item_id, p_available)
  on conflict (tenant_id, menu_item_id, location_id)
    do update set is_available = excluded.is_available;
  update public.menu_item_location l
  set availability_changed_at = at_, sold_out_until = ends, sold_out_by = by_
  where l.tenant_id = t and l.menu_item_id = p_item_id and l.location_id = loc;

  if was is distinct from p_available or held_kind is distinct from in_kind then
    insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
    values (t, 'system', 'pos', 'menu_item.availability_set', 'menu_item', p_item_id,
            jsonb_build_object('location_id', loc, 'is_available', was,
                               'changed_at', held.availability_changed_at,
                               'ends_at', case when was then null else held.sold_out_until end),
            jsonb_build_object('location_id', loc, 'is_available', p_available, 'changed_at', at_,
                               'authorized_by', p_authorized_by, 'device_id', p_device_id,
                               'until', case when p_available then null else p_until end,
                               'ends_at', ends, 'via', p_via, 'pin_session_id', p_pin_session_id));
  end if;
  is_available := p_available;
  changed_at := at_;
  applied := true;
  sold_out_until := ends;
  sold_out_by := by_;
end
$$;

revoke all on function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid, text, text, uuid)
  from public;
grant execute on function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid, text, text, uuid)
  to service_role;

-- As 20261226170000_pos_sold_out_sent.sql, plus the 'sold_out_until' rows at the end.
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
      and not ml.is_available and ml.sold_out_until is not null;
end
$$;
