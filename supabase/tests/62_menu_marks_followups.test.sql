-- #470. Layer: integrity and audit (supabase/migrations/20261211120000_menu_marks_followups.sql).
-- A tenant's default_tax_rate setting is a valid rate or absent, so the push, the snapshot and the
-- tax-default trigger never cast a malformed one. app.set_menu_item_marks writes its own audit row
-- (menu_item.marked, the marks before and after, the request's id) when it changes an item, and none
-- when it changes nothing or refuses. Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000470'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000470'''
\set OWN '''11111111-1111-4111-8111-111111110470'''
\set WAIT '''33333333-3333-4333-8333-333333330470'''
\set FISH '''17000000-0000-7000-8000-000000000470'''

insert into public.tenant (id, name) values (:TA, 'Taquería auditada');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:WAIT, 'Mesero');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :WAIT, 'waiter', null, true);
insert into public.menu_item (tenant_id, id, location_id, name, kind) values (:TA, :FISH, null, 'Pescado del día', 'dish');

-- 1. The rate ------------------------------------------------------------------------------------------
-- The sqlstate of setting the tenant's settings to `s`, or 'ok'
create function pg_temp.save(s jsonb) returns text language plpgsql as $$
begin
  update public.tenant set settings = s where id = 'aaaaaaaa-0000-7000-8000-000000000470';
  return 'ok';
exception when others then
  return sqlstate;
end $$;

select is(pg_temp.save('{}'), 'ok', 'no rate saved is fine (the snapshot sends 0.16)');
select is(pg_temp.save('{"default_tax_rate": "0.16"}'), 'ok', 'IVA 16 %');
select is(pg_temp.save('{"default_tax_rate": "0.08"}'), 'ok', 'the border zone''s 8 %, which re-sends every item');
select is(pg_temp.save('{"default_tax_rate": 0.16}'), '23514',
          'a JSON number is refused (the snapshot parses the rate as the contract''s Rate, a string)');
select is(pg_temp.save('{"default_tax_rate": "0"}'), 'ok', 'zero-rated');
select is(pg_temp.save('{"default_tax_rate": "0.1600"}'), 'ok', 'up to 4 decimals, as the contract''s Rate');
select is(pg_temp.save('{"default_tax_rate": "abc"}'), '23514', 'not a number is refused');
select is(pg_temp.save('{"default_tax_rate": "16"}'), '23514', '16 for 16 % is refused (the rate is a fraction)');
select is(pg_temp.save('{"default_tax_rate": "0.16001"}'), '23514', 'more than 4 decimals is refused');
select is(pg_temp.save('{"default_tax_rate": "-0.16"}'), '23514', 'a negative rate is refused');
select is(pg_temp.save('{"default_tax_rate": ""}'), '23514', 'a blank rate is refused');
select is(pg_temp.save('{"default_tax_rate": null}'), '23514', 'a JSON null is refused (remove the key instead)');
select is(pg_temp.save('{"default_tax_rate": true}'), '23514', 'a boolean is refused');
select is(pg_temp.save('["default_tax_rate"]'), '23514', 'settings that are not a JSON object are refused');
select is(pg_temp.save('{"default_tax_rate": "0.16", "receipt_footer": "Gracias"}'), 'ok',
          'a valid rate never blocks another setting''s change');
select is((select settings ->> 'default_tax_rate' from public.tenant where id = :TA), '0.16',
          'the rate stored is the last valid one');

-- 2. The audit row -------------------------------------------------------------------------------------
-- app.set_menu_item_marks as an account of the tenant: the outcome, or 'ERR <sqlstate>'
create function pg_temp.mark(who uuid, app_role text, open boolean, ver int default null)
returns text language plpgsql as $$
declare
  r record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000000470',
    'app_user_id', who, 'app_role', app_role, 'session', 'account', 'location_ids', null)::text, true);
  set local role authenticated;
  begin
    select * into r from app.set_menu_item_marks('17000000-0000-7000-8000-000000000470', open, null, ver, 'req-470');
    reset role;
    return r.outcome;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

create function pg_temp.audits() returns bigint language sql as $$
  select count(*) from public.audit_log
  where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000470' and action = 'menu_item.marked' $$;

select is(pg_temp.mark(:WAIT, 'waiter', true), 'ERR 42501', 'a waiter is refused');
select is(pg_temp.audits(), 0::bigint, 'a refusal writes no audit row (it rolls back with the call)');
select is(pg_temp.mark(:OWN, 'owner', true), 'changed', 'the owner marks the fish open price');
select results_eq(
  $$select actor_user_id, actor_kind::text, entity_type, entity_id, before, after, request_id
    from public.audit_log
    where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000470' and action = 'menu_item.marked'$$,
  $$values ('11111111-1111-4111-8111-111111110470'::uuid, 'user', 'menu_item',
            '17000000-0000-7000-8000-000000000470'::uuid,
            '{"open_price": false, "sold_by_weight": false}'::jsonb,
            '{"open_price": true, "sold_by_weight": false}'::jsonb, 'req-470')$$,
  'the function itself writes one audit row: who, the item, both marks before and after, the request');
select is(pg_temp.mark(:OWN, 'owner', true), 'same', 'the same value again');
select is(pg_temp.mark(:OWN, 'owner', false, 1), 'stale', 'an old version');
select is(pg_temp.audits(), 1::bigint, 'neither writes another row');

select * from finish();
rollback;
