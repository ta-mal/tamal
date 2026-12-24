-- #1244 (contract v0.58.0): a manager marks a dish sold out ("agotado", 86) from a POS device.
--
-- Until now menu_item_location.is_available was written only by the back office
-- (app.update_menu_item, an account session with catalog.write). A device with no network must be
-- able to mark a dish and send the mark later, and two tablets can disagree, so the mark is a fact
-- with its own clock: `availability_changed_at`, the instant a manager typed their PIN, by the
-- device's clock. The change with the latest clock wins, in any order of arrival.
--
-- 1. The column, and a trigger that stamps the back office's own changes at the server's clock
--    (app.update_menu_item and the menu_item_* writers need no change: any write to is_available
--    that is not the function below's own second write is stamped now()).
-- 2. app.pos_set_item_availability: the one write from a device. The API has already checked the
--    manager's PIN proof (it holds the server secret); this function checks everything the database
--    knows: the device is paired, the person works at its location and holds pos.void (the "manager"
--    of every other thing a PIN allows), the dish is sold there. Then the clock decides. A change
--    that is applied and changes the value writes an audit row; a refused or repeated one writes none.
--    The sync_catalog trigger of menu_item_location puts the dish in every device's next pull.
--
-- A clock ahead of the server's by more than 5 minutes (the contract's clock skew tolerance) is
-- refused (22023, answered 422), never moved, so a wrong tablet clock cannot pin a dish for good.
-- At an equal clock "sold out" wins, so the outcome never depends on the order of arrival.

alter table public.menu_item_location add column availability_changed_at timestamptz;

create function app.stamp_item_availability() returns trigger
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
  end if;
  return new;
end
$$;

create trigger stamp_item_availability before insert or update on public.menu_item_location
  for each row execute function app.stamp_item_availability();

create function app.pos_set_item_availability(
  p_device_id uuid, p_item_id uuid, p_available boolean, p_changed_at timestamptz,
  p_authorized_by uuid,
  out is_available boolean, out changed_at timestamptz, out applied boolean
)
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  held public.menu_item_location;
  at_ timestamptz;
  was boolean;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if not exists (
    select 1 from public.staff s
    where s.tenant_id = t and s.id = p_authorized_by and s.is_active and s.pos_role is not null
      and 'pos.void' = any (app.role_permissions(s.pos_role::text))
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
  if held.availability_changed_at is not null
     and (at_ < held.availability_changed_at
          or (at_ = held.availability_changed_at and p_available and not was)) then
    is_available := was;
    changed_at := held.availability_changed_at;
    applied := false;
    return;
  end if;
  if held.availability_changed_at = at_ and was = p_available then
    is_available := was; -- sent twice: nothing to write, so no new version in every device's pull
    changed_at := at_;
    applied := true;
    return;
  end if;

  -- The trigger stamps a change of the value at the server's clock; the second write puts the
  -- device's own clock over it (the value is unchanged then, so nothing stamps it again).
  insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available)
  values (t, loc, p_item_id, p_available)
  on conflict (tenant_id, menu_item_id, location_id)
    do update set is_available = excluded.is_available;
  update public.menu_item_location l set availability_changed_at = at_
  where l.tenant_id = t and l.menu_item_id = p_item_id and l.location_id = loc;

  if was is distinct from p_available then
    insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
    values (t, 'system', 'pos', 'menu_item.availability_set', 'menu_item', p_item_id,
            jsonb_build_object('location_id', loc, 'is_available', was,
                               'changed_at', held.availability_changed_at),
            jsonb_build_object('location_id', loc, 'is_available', p_available, 'changed_at', at_,
                               'authorized_by', p_authorized_by, 'device_id', p_device_id));
  end if;
  is_available := p_available;
  changed_at := at_;
  applied := true;
end
$$;

revoke all on function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid) from public;
grant execute on function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid) to service_role;
