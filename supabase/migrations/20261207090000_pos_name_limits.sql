-- TM-161: the names a POS snapshot carries are at most 120 characters, the contract's `Name`
-- (packages/api-contracts `tamal_contracts.common.Name`). The POS tables check it already
-- (20261202100000_pos_tables.sql); these older tables did not, so one longer name (an import,
-- an edit) made every snapshot and pull of its location answer 500 for every device.
--
-- Checked when written, never cut in transit: a longer name is refused where it is entered. The
-- SR import answers a refused value as a rejected batch with a Spanish message (`batch.db_refused`).
-- NOT VALID first, so adding a check takes no long lock; then validated. If a stored name is
-- already longer, validation fails the deploy: shorten that row by hand and deploy again.

alter table public.tenant
  add constraint tenant_name_length check (char_length(name) <= 120) not valid;
alter table public.location
  add constraint location_name_length check (char_length(name) <= 120) not valid;
alter table public.menu_category
  add constraint menu_category_name_length check (char_length(name) <= 120) not valid;
alter table public.menu_item
  add constraint menu_item_name_length check (char_length(name) <= 120) not valid;
alter table public.staff
  add constraint staff_display_name_length check (char_length(display_name) <= 120) not valid;

alter table public.tenant validate constraint tenant_name_length;
alter table public.location validate constraint location_name_length;
alter table public.menu_category validate constraint menu_category_name_length;
alter table public.menu_item validate constraint menu_item_name_length;
alter table public.staff validate constraint staff_display_name_length;
