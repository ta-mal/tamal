-- TM-305: app.api_update_settings called directly, as an account with these claims, skips the API's
-- validation: the database alone refuses what would break the sales (a tax rate that is not
-- 0.16 or 0.08, a value of the wrong type, a document without bounds), and only an owner or admin
-- of the claimed tenant may call it. Layer: integrity and access.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-0000000000c5'''
\set TB '''bbbbbbbb-0000-7000-8000-0000000000c5'''
\set OWN '''11111111-1111-4111-8111-1111111111c5'''
\set MGR '''22222222-2222-4222-8222-2222222222c5'''
\set BOWN '''44444444-4444-4444-8444-4444444444c5'''

insert into public.tenant (id, name) values (:TA, 'Taquería ajustes'), (:TB, 'Otra');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:MGR, 'Gerente'), (:BOWN, 'Otro dueño');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :MGR, 'manager', null, true), (:TB, :BOWN, 'owner', null, true);

-- 'OK:<outcome>' or 'ERR <sqlstate>'
create function pg_temp.upd(who uuid, tenant uuid, app_role text, sess text, changes jsonb, ver int default null)
returns text language plpgsql as $$
declare
  r record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', tenant, 'app_user_id', who,
    'app_role', app_role, 'session', sess)::text, true);
  set local role authenticated;
  begin
    select * into r from app.api_update_settings(changes, ver);
    reset role;
    return 'OK:' || r.outcome;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"default_tax_rate": null}'), 'ERR 23514', 'a null tax rate is refused');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"default_tax_rate": 0.16}'), 'ERR 23514', 'a number is not a tax rate');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"default_tax_rate": "0.5"}'), 'ERR 23514', 'nor is 0.5');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"void_reasons": "x"}'), 'ERR 23514', 'a reason list is an array');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"tip_presets_pct": null}'), 'ERR 23514', 'a null list is refused');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"card_fee_pct": 3}'), 'ERR 23514', 'a percentage is a string');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account',
            jsonb_build_object('void_reasons', (select jsonb_agg(jsonb_build_object('code', 'c' || n, 'label_es', repeat('x', 100)))
                                                from generate_series(1, 2000) n))), 'ERR 23514', 'a document without bounds is refused');
select is((select settings from public.tenant where id = :TA), '{}'::jsonb, 'and nothing was saved');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"default_tax_rate": "0.08"}'), 'OK:updated', 'a border-zone rate saves');
select is((select settings ->> 'default_tax_rate' from public.tenant where id = :TA), '0.08', 'as sent');
select is(pg_temp.upd(:MGR, :TA, 'manager', 'account', '{"default_tax_rate": "0.16"}'), 'ERR 42501', 'a manager cannot');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'pin', '{"default_tax_rate": "0.16"}'), 'ERR 42501', 'nor can a PIN session');
select is(pg_temp.upd(:OWN, :TB, 'owner', 'account', '{"default_tax_rate": "0.16"}'), 'ERR 42501',
          'an account is a member of the claimed tenant or it cannot');
select is((select settings from public.tenant where id = :TB), '{}'::jsonb, 'the other tenant is untouched');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"default_tax_rate": "0.08"}', 1), 'OK:stale', 'a stale version');

-- TM-2056: chart_colors
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"chart_colors": "naranja"}'), 'ERR 23514', 'chart_colors is an object');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', '{"chart_colors": {"supplies": "gris"}}'), 'ERR 23514', 'with every concept');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', jsonb_build_object('chart_colors',
            (app.starter_settings() -> 'chart_colors') || '{"profit": "gris"}')), 'ERR 23514', 'and no other');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', jsonb_build_object('chart_colors',
            (app.starter_settings() -> 'chart_colors') || '{"payroll": "#C6B8F3"}')), 'ERR 23514', 'each a key of the palette');
select is((select settings -> 'chart_colors' from public.tenant where id = :TA), app.starter_settings() -> 'chart_colors', 'nothing was saved over them');
select is(pg_temp.upd(:OWN, :TA, 'owner', 'account', jsonb_build_object('chart_colors',
            (app.starter_settings() -> 'chart_colors') || '{"payroll": "gris"}')), 'OK:updated', 'a color of the palette saves');
select is((select settings -> 'chart_colors' ->> 'payroll' from public.tenant where id = :TA), 'gris', 'as sent');
select ok(not app.settings_view((select settings from public.tenant where id = :TA)) ? 'chart_colors',
          'the document the API from before TM-2056 reads does not have the key it refuses');

select * from finish();
rollback;
