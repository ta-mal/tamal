-- #1811 (contract note TM-1811, approved by ERMO 2026-12-27, "pasar-a-estacion", waiter loop r47):
-- "Pasar a…" on a dish of a Cocina ticket adds an order event of the new kind `kitchen_moved` (`by`,
-- `at`, and `data`: `line_id`, `from_station_id`, `to_station_id`). The dish goes to the other
-- station's screen and printer; the line is never rewritten. The rules are
-- tamal_pos_core.kitchen_moves; the database only keeps the facts.
--
-- 1. A new value of app.order_event_kind, appended last. Nothing in this migration uses it (an enum
--    value added in a transaction cannot be used in the same one).
-- 2. app.pos_push_stations: every station of the pushing device's location, archived ones too
--    (as `table_ids`, TM-850: the order flags are worked out again on every push, so a move made
--    before its station was archived must not hold the order later). The push reads them before
--    the merge (`PushContext.station_ids`): a move to any other station (another location's,
--    another tenant's, unknown) is stored and the order held `sync_conflict`, never refused.
--    `prep_station_location_idx` serves it.
-- DB tests: apps/api/tests/pos/test_kitchen_moved_db_1811.py, supabase/tests/99_pos_kitchen_moved.test.sql.

alter type app.order_event_kind add value if not exists 'kitchen_moved';

create function app.pos_push_stations(p_device_id uuid)
returns table (station_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select s.id from public.prep_station s
    where s.tenant_id = t and s.location_id = loc
    order by s.id;
end
$$;

revoke all on function app.pos_push_stations(uuid) from public, anon, authenticated;
grant execute on function app.pos_push_stations(uuid) to service_role;
