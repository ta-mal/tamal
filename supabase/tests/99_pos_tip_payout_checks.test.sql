-- TM-1591. Layer: push apply. The push reads, before the merge, the stored payouts naming the
-- payments its own payouts name (app.pos_push_tip_payouts) and the order of each such payment
-- held at the device's location, or only that it is held in another location of the tenant
-- (app.pos_push_tip_orders); a payout is flagged tip_not_theirs, tip_amount_mismatch or
-- tip_paid_self (supabase/migrations/20261226060000_pos_tip_payout_checks.sql).
begin;
select * from no_plan();

insert into public.tenant (id, name) values
  ('f1591000-0000-7000-8000-000000000000', 'Propinas'), ('f1591000-0000-7000-8000-00000000000b', 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  ('f1591000-0000-7000-8000-000000000000', 'f1591000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f1591000-0000-7000-8000-000000000000', 'f1591000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City'),
  ('f1591000-0000-7000-8000-00000000000b', 'f1591000-0000-7000-8000-0000000000b1', 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f1591000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f1591000-0000-7000-8000-0000000000d1', 'f1591000-0000-7000-8000-000000000000', 'f1591000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1591a'::bytea), 'hex'), 'f1591000-0000-7000-8000-00000000000e');

-- one card payment with a tip, in its own order and drawer, at a location
create function pg_temp.paid(tenant uuid, loc uuid, pay uuid, ord uuid) returns void language plpgsql as $$
declare
  c constant uuid := app.uuid_v7(); s constant uuid := app.uuid_v7();
  who constant uuid := app.uuid_v7(); dev constant uuid := app.uuid_v7();
begin
  insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
    values (dev, tenant, loc, 'T', 'ios', '1.0.0', 'B', encode(sha256(dev::text::bytea), 'hex'), 'f1591000-0000-7000-8000-00000000000e');
  insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq)
    values (s, tenant, loc, dev, '2026-12-26', now(), who, 50000, now(), 2);
  insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
    values (ord, tenant, loc, '2026-12-26', 'B-0001', 'dine_in', 'open', now(), who, who, dev, now(), 3);
  insert into public.pos_check (id, tenant_id, location_id, order_id, seq, label) values (c, tenant, loc, ord, 1, 'Cuenta');
  insert into public.pos_payment (id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip, created_at_device, created_by, device_id)
    values (pay, tenant, loc, ord, c, s, 'card', 10000, 3683, now(), who, dev);
end $$;

select pg_temp.paid('f1591000-0000-7000-8000-000000000000', 'f1591000-0000-7000-8000-0000000000a1',
                    'f1591000-0000-7000-8000-0000000000f1', 'f1591000-0000-7000-8000-0000000000c1');
select pg_temp.paid('f1591000-0000-7000-8000-000000000000', 'f1591000-0000-7000-8000-0000000000a2',
                    'f1591000-0000-7000-8000-0000000000f2', 'f1591000-0000-7000-8000-0000000000c2');
select pg_temp.paid('f1591000-0000-7000-8000-00000000000b', 'f1591000-0000-7000-8000-0000000000b1',
                    'f1591000-0000-7000-8000-0000000000f3', 'f1591000-0000-7000-8000-0000000000c3');

select results_eq(
  $$select payment_id::text, order_id::text, here from app.pos_push_tip_orders('f1591000-0000-7000-8000-0000000000d1',
      array['f1591000-0000-7000-8000-0000000000f1', 'f1591000-0000-7000-8000-0000000000f2',
            'f1591000-0000-7000-8000-0000000000f3', 'f1591000-0000-7000-8000-0000000000f4']::uuid[])$$,
  $$values ('f1591000-0000-7000-8000-0000000000f1', 'f1591000-0000-7000-8000-0000000000c1', true),
           ('f1591000-0000-7000-8000-0000000000f2', null, false)$$,
  'a payment here gives its order; one of another location only that it is elsewhere; another tenant''s or an unknown one nothing');

-- the stored payouts naming the payments, held or not, here only
select lives_ok($$select app.pos_push_write_shift('f1591000-0000-7000-8000-0000000000d1',
  jsonb_build_object(
    'id', 'f1591000-0000-7000-8000-00000000e000', 'location_id', 'f1591000-0000-7000-8000-0000000000a1',
    'device_id', 'f1591000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-26',
    'opened_at', '2026-12-26T14:00:00-06:00', 'opened_by', 'f1591000-0000-7000-8000-00000000000e',
    'opening_float', 150000, 'status', 'open', 'updated_at', '2026-12-26T14:00:00-06:00',
    'flags', '[]'::jsonb))$$,
  'the drawer is written');

create function pg_temp.payout(id text, covers text[], flags jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'id', id, 'shift_id', 'f1591000-0000-7000-8000-00000000e000', 'kind', 'tip_payout', 'amount', 3683,
    'reason_code', 'waiter_card_tips', 'from_staff_id', 'f1591000-0000-7000-8000-00000000000e',
    'covers_payment_ids', to_jsonb(covers), 'created_at', '2026-12-26T21:00:00-06:00',
    'created_by', 'f1591000-0000-7000-8000-00000000000e',
    'device_id', 'f1591000-0000-7000-8000-0000000000d1', 'flags', flags) $$;

select lives_ok($$select app.pos_push_write_cash_movement('f1591000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1591000-0000-7000-8000-00000000e001', array['f1591000-0000-7000-8000-0000000000f1'],
                 '["tip_not_theirs", "tip_amount_mismatch", "tip_paid_self"]'::jsonb))$$,
  'a payout carrying the three new flags is written');
select lives_ok($$select app.pos_push_write_cash_movement('f1591000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1591000-0000-7000-8000-00000000e002', array['f1591000-0000-7000-8000-0000000000f9'],
                 '["permission_missing"]'::jsonb))$$,
  'and a held one of another payment');
select lives_ok($$select app.pos_push_write_cash_movement('f1591000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1591000-0000-7000-8000-00000000e003', array['f1591000-0000-7000-8000-0000000000f8'],
                 '[]'::jsonb))$$,
  'and one of a payment the push does not ask about');
-- review round 1: a payout of the same payment ids written at another location, or in another
-- tenant, is never read by this device
insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, from_staff_id,
                                      covers_payment_ids, created_at_device, created_by, device_id, change_seq)
  select p.tenant_id, p.location_id, p.shift_id, 'tip_payout', 3683, 'waiter_card_tips', p.created_by,
         array['f1591000-0000-7000-8000-0000000000f1', 'f1591000-0000-7000-8000-0000000000f9']::uuid[],
         now(), p.created_by, p.device_id, 9
  from public.pos_payment p
  where p.id in ('f1591000-0000-7000-8000-0000000000f2', 'f1591000-0000-7000-8000-0000000000f3');
select is((select count(*)::int from public.pos_cash_movement where kind = 'tip_payout'
             and covers_payment_ids @> array['f1591000-0000-7000-8000-0000000000f9']::uuid[]), 3,
          'two payouts elsewhere name the same ids');
select results_eq(
  $$select movement_id::text from app.pos_push_tip_payouts('f1591000-0000-7000-8000-0000000000d1',
      array['f1591000-0000-7000-8000-0000000000f1', 'f1591000-0000-7000-8000-0000000000f9']::uuid[])$$,
  $$values ('f1591000-0000-7000-8000-00000000e001'), ('f1591000-0000-7000-8000-00000000e002')$$,
  'every stored payout naming one of the payments, held or not');
select is_empty(
  $$select * from app.pos_push_covered('f1591000-0000-7000-8000-0000000000d1',
      array['f1591000-0000-7000-8000-0000000000f1']::uuid[])$$,
  'a payout is no receipt');
select throws_ok($$select app.pos_push_write_cash_movement('f1591000-0000-7000-8000-0000000000d1',
  pg_temp.payout('f1591000-0000-7000-8000-00000000e004', array['f1591000-0000-7000-8000-0000000000f1'],
                 '["tip_made_up"]'::jsonb))$$,
  '23514', null, 'a flag the contract does not know is still refused');

select ok(not has_function_privilege('anon', 'app.pos_push_tip_payouts(uuid, uuid[])', 'execute'), 'anon cannot read payouts');
select ok(not has_function_privilege('authenticated', 'app.pos_push_tip_payouts(uuid, uuid[])', 'execute'), 'nor authenticated');
select ok(has_function_privilege('service_role', 'app.pos_push_tip_payouts(uuid, uuid[])', 'execute'), 'service_role can');
select ok(not has_function_privilege('anon', 'app.pos_push_tip_orders(uuid, uuid[])', 'execute'), 'anon cannot read orders');
select ok(not has_function_privilege('authenticated', 'app.pos_push_tip_orders(uuid, uuid[])', 'execute'), 'nor authenticated');
select ok(has_function_privilege('service_role', 'app.pos_push_tip_orders(uuid, uuid[])', 'execute'), 'service_role can');

select * from finish();
rollback;
