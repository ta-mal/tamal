-- TM-850 (follow-up of #170): the push context also names the tables of the device's location, so
-- an order moved to a table of another location is stored and held (`sync_conflict`) instead of
-- passing unseen (docs/tamal/03-api-contract.md section 5, rule 1: the server never refuses).
--
-- The same function and signature as 20261205090000_pos_push_apply.sql, with one more kind:
--   table   every table of the location, archived ones too (an order may sit on a table archived
--           since), value null. A table of another location or tenant is not listed.
-- Grants stay as they were (`create or replace` keeps them). The rows of the other kinds are
-- unchanged.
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
    where dt.tenant_id = t and dt.location_id = loc;
end
$$;
