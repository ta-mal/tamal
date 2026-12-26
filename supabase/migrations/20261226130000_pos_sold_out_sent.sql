-- #1626 (proposed, recommended default; contract v0.130.0): a dish sent to the kitchen while
-- the location held it agotado (sold out).
--
-- 1. One flag (tamal_contracts.pos.SyncFlag): sold_out_sent, on an order with a line the server
--    first learns was sent (`sent_at`) at or after the instant its dish was marked agotado at the
--    order's location. Raised by tamal_pos_core.sold_out when the push arrives and kept; it
--    holds and refuses nothing.
-- 2. app.pos_push_context answers the dishes of the push that the device's location holds
--    agotado, each with the instant of its mark (`availability_changed_at`, null when the dish
--    was marked before that column was kept), as rows of kind 'sold_out'. An API that does not
--    know the kind yet skips it (TM-922).

-- As 20261226100000_pos_hand_over_unverified.sql, plus the flag at the end.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted', 'device_qr_fact',
    'table_cash_cleared', 'duplicate_hand_in', 'tip_not_theirs', 'tip_amount_mismatch',
    'tip_paid_self', 'hand_over_unverified', 'sold_out_sent']
$$;

-- As 20261225130000_pos_waiter_cash_leftovers.sql, plus the 'sold_out' rows at the end.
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
      and not ml.is_available;
end
$$;
