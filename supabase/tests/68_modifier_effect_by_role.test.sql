-- TM-555 (from the review of #553). Layers: policy. What choosing a modifier option does to the
-- recipe (modifier_option_effect: "+30 ml of oat milk") is costing data: the API returns it only to
-- a caller with costing.read, and a person's session reading the table directly (REST, as
-- `authenticated`) now needs costing.read too. A cashier, a waiter or a kitchen login, by account or
-- by PIN, reads no effect; owner, manager, admin and support read every one. 10_isolation runs the
-- rule over every claim shape with generated rows; this file states it on the El Güero seed.
begin;
select * from no_plan();

select is((select obj_description('public.modifier_option_effect'::regclass, 'pg_class')),
          'rls_class=T;perm=costing.read',
          'modifier_option_effect is a tenant table that asks for costing.read');

-- how many of El Güero's effects a member with these claims reads ---------------------------------
create function pg_temp.seen(claims text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  select count(*) into n from public.modifier_option_effect;
  reset role;
  return n;
end $$;

create function pg_temp.claims(app_role text, session text) returns text language sql as $$
  select jsonb_build_object('role', 'authenticated', 'tenant_id', '03299e41-28bd-5779-bcc6-0e5e76580fad',
                            'location_ids', null, 'app_role', app_role, 'session', session)::text
$$;

create temp table member (app_role text, session text, reads boolean);
insert into member values
  ('owner', 'account', true), ('manager', 'account', true), ('admin', 'account', true), ('support', 'account', true),
  ('owner', 'pin', false), ('manager', 'pin', false),  -- #643: costing.read needs an account
  ('cashier', 'account', false), ('waiter', 'account', false), ('kitchen', 'account', false),
  ('cashier', 'pin', false), ('waiter', 'pin', false), ('kitchen', 'pin', false);

select ok((select count(*) from public.modifier_option_effect
           where tenant_id = '03299e41-28bd-5779-bcc6-0e5e76580fad') > 0,
          'the seed has modifier effects to read');

create temp table outcome as
select m.app_role, m.session, m.reads, pg_temp.seen(pg_temp.claims(m.app_role, m.session)) as seen,
       (select count(*) from public.modifier_option_effect
        where tenant_id = '03299e41-28bd-5779-bcc6-0e5e76580fad') as seed
from member m;

select is((select string_agg(app_role || '/' || session, ',' order by app_role, session)
           from outcome where not reads and seen <> 0), null,
          'a cashier, a waiter or a kitchen login reads no modifier effect, by account or by PIN, nor does anyone by PIN');
select is((select string_agg(app_role || '/' || session, ',' order by app_role, session)
           from outcome where reads and seen <> seed), null,
          'owner, manager, admin and support (costing.read) accounts read every effect of their tenant');
select is(pg_temp.seen('{"role":"authenticated","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":null}'),
          0::bigint, 'a claim without app_role reads no effect (fail-closed)');
select is(pg_temp.seen('{"role":"authenticated","tenant_id":"aaaaaaaa-0000-7000-8000-000000000009","location_ids":null,"app_role":"owner","session":"account"}'),
          0::bigint, 'the owner of another tenant reads none of El Güero''s effects');

-- The audit rows of a modifier group change (20261212140000_modifier_group_writes.sql) carry the
-- options' effects in before/after, and audit_log asks for reports.read. So every role that holds
-- reports.read must hold costing.read too, or the audit log would show it recipe quantities.
select is((select string_agg(r, ',' order by r)
           from unnest(array['owner', 'admin', 'manager', 'support', 'cashier', 'waiter', 'kitchen']) r
           where 'reports.read' = any (app.role_permissions(r)) and not 'costing.read' = any (app.role_permissions(r))),
          null, 'every role that reads the audit log (reports.read) also holds costing.read');

select * from finish();
rollback;
