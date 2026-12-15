-- #912 (database part): the masking rules for event data and a moment, and the function the
-- migration runs once over labels, shift texts, event data, sales copies and audit copies. It
-- keeps a discount's note (a PIN proof signs it), records itself once per tenant with counts only,
-- and finds nothing the second time. (A pytest runs the SQL and Python rules over the same texts.)
begin;
select plan(19);

select is(app.redact_card_data('{"printer": "tarjeta 4242 4242 4242 4242"}'),
          '{"printer": "tarjeta **** **** **** 4242"}'::jsonb, 'a string in event data');
select is(app.redact_card_data('{"4242424242424242": 1}'), '{"************4242": 1}'::jsonb, 'a key');
select is(app.redact_card_data('{"n": 4242424242424242}'), '{"n": "************4242"}'::jsonb, 'a number that is a card becomes text');
select is(app.redact_card_data('{"n": 4242424242424242.0}'), '{"n": "************4242"}'::jsonb, 'a whole float is read without .0');
select is(app.redact_card_data('{"n": 7, "ok": true, "none": null}'), '{"n": 7, "ok": true, "none": null}'::jsonb, 'other numbers and values stay');
select is(app.redact_card_data('{"id": "41111111-1111-1111-1111-111111111111"}'), '{"id": "41111111-1111-1111-1111-111111111111"}'::jsonb, 'a canonical id stays');
select is(app.redact_card_data('{"at": "2026-12-15T10:00:00.411111111Z"}'), '{"at": "2026-12-15T10:00:00.411111111Z"}'::jsonb, 'a real moment stays');
select is(app.redact_card_data('{"at": "2026-12-15T10:99:99.999999992"}'), '{"at": "2026-12-15T10:**:**.*****9992"}'::jsonb, 'a lookalike of a moment is text');
select ok(app.is_real_moment('2028-02-29T23:59:59Z') and not app.is_real_moment('2027-02-29T10:00:00Z'), 'leap days');
select is(app.redact_card_names('[{"name": "con 4242 4242 4242 4242", "qty": 1}]'),
          '[{"name": "con **** **** **** 4242", "qty": 1}]'::jsonb, 'an option name');
select is(app.redact_card_order_doc('{"table_label": "4242424242424242", "lines": [{"name": "4242424242424242", "modifiers": [], "discount": {"note": "4242424242424242"}}]}'),
          '{"table_label": "************4242", "lines": [{"name": "4242424242424242", "modifiers": [], "discount": {"note": "4242424242424242"}}]}'::jsonb,
          'an order document: a line name and a discount note are not touched');
select is(app.redact_card_keys('{"close": {"note": "4242424242424242", "by": "x"}}', array['note']),
          '{"close": {"note": "************4242", "by": "x"}}'::jsonb, 'the texts of a shift document');

-- the function the migration runs
insert into public.tenant (id, name) values ('aaaaaaaa-0000-7000-8000-0000000000d1', 'Tenant D');
insert into public.audit_log (id, tenant_id, actor_kind, action, entity_type, entity_id, before, after) values
  ('0a0d0000-0000-7000-8000-0000000000d1', 'aaaaaaaa-0000-7000-8000-0000000000d1', 'system', 'pos_order.push_merged', 'pos_order',
   '0de70000-0000-7000-8000-0000000000d1', null,
   '{"table_label": "mesa 4242 4242 4242 4242", "discount": {"note": "4242 4242 4242 4242"}, "events": [{"data": {"a": "4242 4242 4242 4242"}}]}'),
  ('0a0d0000-0000-7000-8000-0000000000d2', 'aaaaaaaa-0000-7000-8000-0000000000d1', 'system', 'pos_shift.push_merged', 'pos_shift',
   '0de70000-0000-7000-8000-0000000000d2', null,
   '{"close": {"note": "4242 4242 4242 4242"}}');
select throws_ok($$select app.mask_stored_card_texts()$$, '42501', 'audit_log is append-only',
                 'with the append-only trigger in place the function stops: it lifts nothing itself');
alter table public.audit_log disable trigger audit_log_no_row_mutation;
select is((app.mask_stored_card_texts() ->> 'audit_log')::int, 2, 'the function says what it masked');
select is((select after from public.audit_log where id = '0a0d0000-0000-7000-8000-0000000000d1'),
          '{"table_label": "mesa **** **** **** 4242", "discount": {"note": "4242 4242 4242 4242"}, "events": [{"data": {"a": "**** **** **** 4242"}}]}'::jsonb,
          'the order copy is masked but for the discount note');
select is((select after from public.audit_log where id = '0a0d0000-0000-7000-8000-0000000000d2'),
          '{"close": {"note": "**** **** **** 4242"}}'::jsonb, 'the shift copy is masked');
select is((select count(*) from public.audit_log where tenant_id = 'aaaaaaaa-0000-7000-8000-0000000000d1' and action = 'pos.card_texts_masked'),
          1::bigint, 'one event for the tenant');
select is(app.mask_stored_card_texts(), '{}'::jsonb, 'a second run finds nothing');
alter table public.audit_log enable trigger audit_log_no_row_mutation;
select is((select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
           where c.relnamespace = 'public'::regnamespace and not t.tgisinternal and t.tgenabled <> 'O'
             and c.relname in ('audit_log', 'pos_order_event', 'pos_check', 'pos_shift', 'pos_order_line', 'pos_order')),
          0::bigint, 'no trigger of these tables is left disabled (what the migration lifted is back)');

select * from finish();
rollback;
