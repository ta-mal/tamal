-- TM-1830 (proposed, recommended default, waiter loop r52; contract v0.206.0, no field changes):
-- a table whose bill was joined into another table's stays taken while that bill is open. An order
-- opened on it after the join, by a tablet that had not heard of it, is stored and flagged
-- `sync_conflict` for a manager to merge or move; never refused (tamal_pos_core.joined_table).
--
-- app.pos_push_context also answers, for the device's location, each table another open bill took in:
-- rows of kind 'joined_table' with the table's id and `<holding bill id> <instant>` as value: the
-- joined bill's `cancelled_at` as ISO 8601 with its offset (the earliest when two bills took one
-- table), the holding bill being the open one a chain of joins ends at. The rule of tamal_pos_core.joined_table.joined_tables_of, run against this function by a
-- db test. An API that does not know the kind yet skips it (TM-922).

-- As 20261227160000_pos_sold_out_day.sql, plus the 'joined_table' rows at the end.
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
    ) j;
end
$$;
