-- TM-659 (#659, proposed): a PIN session reads no count cost and no alert that carries money.
--
-- #643 and #648 keep dish costs and purchase prices from a PIN session (a 10-minute token on a
-- shared tablet). Two cost figures still sat behind permissions the database leaves it:
--
-- 1. A count's expected quantities and their unit cost (stock_count_expected) asked for
--    inventory.write. The API holds that write back from a PIN session (PIN_SESSION_HELD_WRITES),
--    the database does not, so a manager by PIN read what each counted ingredient cost. The table
--    now asks for costing.read, which no PIN session holds. By account the readers are the same
--    owner, admin and manager, plus support, which reads the variance already (count_variance
--    answers costing.read).
-- 2. An alert asked for alerts.read alone. A price increase carries old, new and average unit
--    prices; a count's variance its money; a margin breach a dish's food cost. Those kinds now ask
--    for costing.read as well: a PIN session reads only low_stock, as the mock already answers
--    (#643). Every role that holds alerts.read by account holds costing.read, so an account reads
--    what it read. A kind added later is costing data until it is listed here.
--
-- Pending changes (proposed prices) and the audit log stay as they are: class F, read only with
-- every location, and a PIN session is always at its tablet's location alone
-- (mermia_api.v1.session.pin_caller). supabase/tests/99_pin_session_count_alert_costs.test.sql
-- proves all three.

-- 1. A count's expected cost -----------------------------------------------------------------------
comment on table public.stock_count_expected is 'rls_class=L;loc_col=location_id';
select app.require_permission('public.stock_count_expected', 'costing.read');

-- 2. Alerts with money -------------------------------------------------------------------------------
-- app.require_permission's policy, with the kind's rule after the table's own permission (the
-- catalog test reads the first one the policy names).
drop policy rls_select on public.alert;
create policy rls_select on public.alert for select to authenticated using (
  tenant_id = (select app.current_tenant_id())
  and ((select app.has_all_locations())
       or (location_id is null and (select app.has_location_list()))
       or location_id = any ((select app.location_scope_ids())::uuid[]))
  and (select app.has_permission('alerts.read'))
  and (kind = 'low_stock' or (select app.has_permission('costing.read'))));
