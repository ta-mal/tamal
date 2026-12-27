-- TM-1753 (#1753, follow-up of #1743, proposed "fondo-solo-reabre"): an open shift's money is for
-- who may reopen, in row-level security too.
--
-- Since #1666 and #1743 the API answers an open shift (its opening_float, the floats its tablets
-- sent in `received`, a resolution's float) and its cash movements only to a holder of
-- `pos.reopen` (owner, admin, manager; by account or PIN): with the float, the cash rows and the
-- cash sales add up to what the drawer should hold, which the blind count keeps from the cashier.
-- The policies of both tables asked only for `reports.read`, so a person's session that holds it
-- without `pos.reopen` (support) passed them for an open shift. Nothing reaches that today (only
-- the API sets a person's claims, and it reads shifts as the backend), but a claim issued another
-- way would.
--
-- 1. pos_shift: an open shift (`status = 'open'`) also asks for `pos.reopen`. A counted one reads
--    as before. The row is left out whole, as the API leaves it out of `GET /v1/shifts`: a
--    column grant cannot follow the row's status, and `received` and the resolution carry floats.
-- 2. pos_cash_movement: a movement also asks for `pos.reopen`, unless the shift it names is a
--    counted shift of the same tenant and location that the session reads (the `exists` runs
--    under pos_shift's policy). A shift id is stored as sent, so a movement whose shift has not
--    reached the server, or that names another location's shift, is treated as open. A misbehaving
--    paired tablet could still file a movement of the open drawer under a counted shift of its own
--    location; the push stores what it is sent, so that one is the device's to get right.
-- 3. audit_log: each push of a shift is audited with its whole document (opening_float,
--    received), each cash movement with its amount, and a cleared shift conflict with its floats
--    (entity_type `pos_shift` or `pos_cash_movement`). Those rows also ask for `pos.reopen`, unless
--    the shift, or the movement's shift, is now counted. Every other audit row reads as before.
--
-- All three are app.require_permission's policy (20261202100000_pos_tables.sql) with the rule after
-- the table's own permission, as 20261215110000_pin_session_no_count_or_alert_cost.sql did for
-- alerts: supabase/tests/00_catalog.test.sql reads the first permission a policy names, which stays
-- `reports.read`, and the table comments are unchanged.
--
-- Not affected: the device's snapshot and pull (`app.pos_sync_*`, `app.pos_snapshot_documents`,
-- the document functions) and every API read of shifts run as service_role, which row-level
-- security does not filter; the paired tablet keeps the open shift by design (#1666). No function
-- granted to `authenticated` reads these tables. supabase/tests/99_pos_open_shift_float_rls.test.sql
-- proves it.

drop policy rls_select on public.pos_shift;
create policy rls_select on public.pos_shift for select to authenticated using (
  tenant_id = (select app.current_tenant_id())
  and ((select app.has_all_locations())
       or (location_id is null and (select app.has_location_list()))
       or location_id = any ((select app.location_scope_ids())::uuid[]))
  and (select app.has_permission('reports.read'))
  and (status <> 'open' or (select app.has_permission('pos.reopen'))));

drop policy rls_select on public.pos_cash_movement;
create policy rls_select on public.pos_cash_movement for select to authenticated using (
  tenant_id = (select app.current_tenant_id())
  and ((select app.has_all_locations())
       or (location_id is null and (select app.has_location_list()))
       or location_id = any ((select app.location_scope_ids())::uuid[]))
  and (select app.has_permission('reports.read'))
  and ((select app.has_permission('pos.reopen'))
       or exists (select 1 from public.pos_shift s
                  where s.tenant_id = pos_cash_movement.tenant_id
                    and s.id = pos_cash_movement.shift_id
                    and s.location_id = pos_cash_movement.location_id
                    and s.status = 'closed')));

drop policy rls_select on public.audit_log;
create policy rls_select on public.audit_log for select to authenticated using (
  tenant_id = (select app.current_tenant_id())
  and (select app.has_all_locations())
  and (select app.has_permission('reports.read'))
  and (entity_type is null or entity_type not in ('pos_shift', 'pos_cash_movement')
       or (select app.has_permission('pos.reopen'))
       or (entity_type = 'pos_shift'
           and exists (select 1 from public.pos_shift s
                       where s.tenant_id = audit_log.tenant_id and s.id = audit_log.entity_id
                         and s.status = 'closed'))
       or (entity_type = 'pos_cash_movement'
           and exists (select 1 from public.pos_cash_movement m
                       join public.pos_shift s on s.tenant_id = m.tenant_id and s.id = m.shift_id
                                              and s.location_id = m.location_id
                       where m.tenant_id = audit_log.tenant_id and m.id = audit_log.entity_id
                         and s.status = 'closed'))));
