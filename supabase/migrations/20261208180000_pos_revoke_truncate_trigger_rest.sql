-- TM-311: no TRUNCATE and no TRIGGER for the backend on the rest of the POS tables.
-- Resolves the `-- TODO: #311` above the revoke in part 4 of 20261208120000_pairing_pin_hardening.sql
-- (merged migrations are never edited, so that line stays there; this file is where it is done).
--
-- Supabase's default privileges give service_role TRUNCATE and TRIGGER on every public table. Part 4
-- of the hardening migration took them away on five tables. TRUNCATE skips the row grants and
-- the row triggers, and a trigger the backend created would run as the table owner inside the
-- definer functions (for example app.record_catalog_change and the touch_sync triggers write
-- sync_change and sync_counter). No flow of the backend truncates a table or creates a trigger: a
-- grep over apps/, supabase/ and the seed finds neither outside tests, and the tests that create
-- triggers run on non-POS tables (recipe, recipe_line, dish_cost_*, ingredient_price,
-- menu_item_price) as the connection's superuser.
--
-- Tables of 20261202100000_pos_tables.sql that still had both (the other ones, staff,
-- staff_location, pos_device, the two pairing tables, pos_order_event, pos_cash_movement,
-- pos_pin_session and stock_movement, already had none):
revoke truncate, trigger on
  public.prep_station, public.menu_item_location, public.dining_area, public.dining_table,
  public.modifier_group, public.modifier_option, public.modifier_option_effect,
  public.menu_item_modifier_group,
  public.pos_order, public.pos_check, public.pos_order_line, public.pos_payment, public.pos_shift,
  public.sync_counter, public.sync_change,
  public.pos_session_token, public.pos_push_key
from service_role;

-- Not done here: the ERP tables, the sales fact tables and the older shared tables keep both
-- privileges; they are not POS tables and the issue names the POS ones.
