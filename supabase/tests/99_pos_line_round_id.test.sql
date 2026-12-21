-- TM-1261. Layer: integrity. The round a line went out in (20261221090000_pos_line_round_id.sql):
-- read back by app.pos_order_document next to `sent_at`; it changes only together with the
-- earliest `sent_at` (the guard: an earlier send replaces it, a later one or clearing is refused).
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set O1 '''0e0e0e0e-0000-7000-8000-000000000001'''
\set C1 '''c1c1c1c1-0000-7000-8000-000000000001'''
\set L1 '''11111111-0000-7000-8000-000000000001'''
\set L2 '''11111111-0000-7000-8000-000000000002'''
\set M1 '''33333333-0000-7000-8000-000000000001'''
\set U1 '''11111111-1111-4111-8111-111111111111'''
\set R1 '''aaaa0000-0000-4000-8000-000000000001'''
\set R2 '''aaaa0000-0000-4000-8000-000000000002'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, change_seq)
values (:O1, :TA, :A1, '2027-01-01', 'A-1', 'takeout', now(), :U1, :U1, :U1, now(), 0);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq)
values (:C1, :TA, :A1, :O1, 1);
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax,
                                   sent_at, round_id)
values (:L1, :TA, :A1, :O1, :C1, :M1, 'Taco', 1, 1000, 0.16, now(), :U1, :U1, 0, 0, 0, 0,
        '2027-01-01 12:00:00+00', :R1),
       (:L2, :TA, :A1, :O1, :C1, :M1, 'Taco', 1, 1000, 0.16, now(), :U1, :U1, 0, 0, 0, 0, null, null);

select is(app.pos_order_document(:TA, :O1) -> 'lines' -> 0 ->> 'round_id', 'aaaa0000-0000-4000-8000-000000000001',
          'the document carries the round of a sent line');
select is(app.pos_order_document(:TA, :O1) -> 'lines' -> 1 -> 'round_id', 'null'::jsonb,
          'a line nobody sent reads null');

select lives_ok($$update public.pos_order_line set sent_at = '2027-01-01 11:59:00+00',
                  round_id = 'aaaa0000-0000-4000-8000-000000000002'
                  where id = '11111111-0000-7000-8000-000000000001'$$, 'an earlier send replaces the round with it');
select throws_ok($$update public.pos_order_line set sent_at = '2027-01-01 12:30:00+00',
                   round_id = 'aaaa0000-0000-4000-8000-000000000001'
                   where id = '11111111-0000-7000-8000-000000000001'$$,
                 '42501', null, 'a later send does not');
select throws_ok($$update public.pos_order_line set sent_at = null, round_id = null
                   where id = '11111111-0000-7000-8000-000000000001'$$,
                 '42501', null, 'and the round is never cleared with the send');
select lives_ok($$update public.pos_order_line set sent_at = '2027-01-01 12:05:00+00',
                  round_id = 'aaaa0000-0000-4000-8000-000000000001'
                  where id = '11111111-0000-7000-8000-000000000002'$$, 'a line first sent takes its round');

select * from finish();
rollback;
