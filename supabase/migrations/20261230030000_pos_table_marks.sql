-- #1923 (contract v0.258.0, proposed, recommended default "apartar-mesa", waiter loop r75): a free
-- table held for a reservation ("Apartada 21:00 · García") or out of service, from a POS device.
--
-- Two facts of a table, each with its own clock (contract section 5.15): the hold (held, the hour,
-- a short name) and the service (out of service or not). The change with the latest clock wins in
-- any order of arrival; at an equal clock the rule of tamal_pos_core.table_marks picks one (a hold
-- over none, the later hour, the greater name by code point, the greater person; out of service
-- over in service, the greater person). Shared vectors: packages/api-contracts/vectors/table_marks.json.
--
-- 1. public.pos_table_mark: one row per table ever marked, written only by the function below.
--    Backend only (no back office read: the name is personal data). Its sync trigger puts the
--    table in every device's next pull at its location, as an edit of the table does.
-- 2. app.pos_set_table_mark: the one write. The API has already checked the PIN session (it holds
--    the server secret); this function checks what the database knows: the device is paired, the
--    person works at its location and holds pos.sell (a hold) or pos.void (the service), the table
--    is an active table of that location. A clock more than 5 minutes ahead of the server's is
--    refused (22023), never moved. A change that is applied and changes something writes one audit
--    row, which never carries the name (only whether there is one).
--
-- A hold never refuses or flags a sale: the push does not read this table.

create table public.pos_table_mark (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  table_id uuid not null,
  held boolean,
  held_for text check (held_for ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  hold_name text check (char_length(hold_name) between 1 and 24),
  hold_changed_at timestamptz,
  hold_by uuid,
  out_of_service boolean,
  service_changed_at timestamptz,
  service_by uuid,
  unique (tenant_id, id),
  unique (tenant_id, table_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, table_id) references public.dining_table (tenant_id, id) on delete restrict,
  check ((held is null) = (hold_changed_at is null)),
  check ((out_of_service is null) = (service_changed_at is null)),
  check (coalesce(held, false) or (held_for is null and hold_name is null))
);

select app.finish_table('public.pos_table_mark', 'backend');
-- As every POS table: the backend neither empties it nor hangs triggers on it.
revoke truncate, trigger on public.pos_table_mark from service_role;

create constraint trigger sync_catalog after insert or update or delete on public.pos_table_mark
  deferrable initially deferred for each row
  execute function app.record_catalog_change('table', 'location', 'table_id');

create function app.pos_set_table_mark(
  p_device_id uuid, p_table_id uuid, p_kind text, p_on boolean, p_held_for text, p_name text,
  p_changed_at timestamptz, p_by uuid, p_session_id uuid,
  out held boolean, out held_for text, out hold_name text, out hold_changed_at timestamptz,
  out hold_by uuid, out out_of_service boolean, out service_changed_at timestamptz,
  out service_by uuid, out applied boolean
)
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  needs text;
  m public.pos_table_mark;
  new_for text;
  new_name text;
  stands boolean;
  same boolean;
begin
  if p_kind not in ('hold', 'out_of_service') then
    raise exception 'kind % is not hold or out_of_service', p_kind using errcode = '22023';
  end if;
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  needs := case p_kind when 'hold' then 'pos.sell' else 'pos.void' end;
  if not exists (
    select 1 from public.staff s
    where s.tenant_id = t and s.id = p_by and s.is_active and s.pos_role is not null
      and needs = any (app.role_permissions(s.pos_role::text))
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
  ) then
    raise exception 'staff % may not mark a table at this location', p_by using errcode = '42501';
  end if;
  perform 1 from public.dining_table dt
  join public.dining_area a on a.tenant_id = dt.tenant_id and a.id = dt.area_id
  where dt.tenant_id = t and dt.id = p_table_id and dt.location_id = loc
    and dt.is_active and a.is_active
  for no key update of dt;
  if not found then
    raise exception 'table % is not at this location', p_table_id using errcode = 'P0002';
  end if;
  if p_changed_at > now() + interval '5 minutes' then
    raise exception 'changed_at % is ahead of the server clock', p_changed_at using errcode = '22023';
  end if;

  insert into public.pos_table_mark (tenant_id, location_id, table_id)
  values (t, loc, p_table_id) on conflict (tenant_id, table_id) do nothing;
  select * into m from public.pos_table_mark x
  where x.tenant_id = t and x.table_id = p_table_id for update;

  if p_kind = 'hold' then
    new_for := case when p_on then p_held_for end;
    new_name := case when p_on then p_name end;
    -- The order of a hold: its clock, a hold over none, the hour, the name (code point), the person.
    stands := m.hold_changed_at is null
      or row(p_changed_at, p_on::int, coalesce(new_for, '') collate "C",
             coalesce(new_name, '') collate "C", p_by::text collate "C")
         >= row(m.hold_changed_at, m.held::int,
                case when m.held then coalesce(m.held_for, '') else '' end collate "C",
                case when m.held then coalesce(m.hold_name, '') else '' end collate "C",
                coalesce(m.hold_by::text, '') collate "C");
    same := m.hold_changed_at = p_changed_at and m.held = p_on
      and m.held_for is not distinct from new_for and m.hold_name is not distinct from new_name
      and m.hold_by is not distinct from p_by;
    if stands and not same then
      update public.pos_table_mark x
      set held = p_on, held_for = new_for, hold_name = new_name,
          hold_changed_at = p_changed_at, hold_by = p_by
      where x.tenant_id = t and x.table_id = p_table_id;
      insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
      values (t, 'system', 'pos', 'table.hold_set', 'dining_table', p_table_id,
              jsonb_build_object('location_id', loc, 'held', m.held, 'held_for', m.held_for,
                                 'has_name', m.hold_name is not null, 'changed_at', m.hold_changed_at),
              jsonb_build_object('location_id', loc, 'held', p_on, 'held_for', new_for,
                                 'has_name', new_name is not null, 'changed_at', p_changed_at,
                                 'by', p_by, 'device_id', p_device_id, 'pin_session_id', p_session_id));
    end if;
  else
    stands := m.service_changed_at is null
      or row(p_changed_at, p_on::int, p_by::text collate "C")
         >= row(m.service_changed_at, m.out_of_service::int, coalesce(m.service_by::text, '') collate "C");
    same := m.service_changed_at = p_changed_at and m.out_of_service = p_on
      and m.service_by is not distinct from p_by;
    if stands and not same then
      update public.pos_table_mark x
      set out_of_service = p_on, service_changed_at = p_changed_at, service_by = p_by
      where x.tenant_id = t and x.table_id = p_table_id;
      insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
      values (t, 'system', 'pos', 'table.service_set', 'dining_table', p_table_id,
              jsonb_build_object('location_id', loc, 'out_of_service', m.out_of_service,
                                 'changed_at', m.service_changed_at),
              jsonb_build_object('location_id', loc, 'out_of_service', p_on, 'changed_at', p_changed_at,
                                 'by', p_by, 'device_id', p_device_id, 'pin_session_id', p_session_id));
    end if;
  end if;

  select x.held, x.held_for, x.hold_name, x.hold_changed_at, x.hold_by,
         x.out_of_service, x.service_changed_at, x.service_by
  into held, held_for, hold_name, hold_changed_at, hold_by,
       out_of_service, service_changed_at, service_by
  from public.pos_table_mark x where x.tenant_id = t and x.table_id = p_table_id;
  applied := stands;
end
$$;

revoke all on function app.pos_set_table_mark(uuid, uuid, text, boolean, text, text, timestamptz, uuid, uuid)
  from public;
grant execute on function app.pos_set_table_mark(uuid, uuid, text, boolean, text, text, timestamptz, uuid, uuid)
  to service_role;
