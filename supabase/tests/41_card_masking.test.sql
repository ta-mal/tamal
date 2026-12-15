-- #867: no card number or CLABE stays in the database. The masking rules in SQL, the mask-only
-- guard (app.is_mask_of; the trigger itself is in 41_pos_integrity), and the function the migration
-- runs once over what was stored before: it masks the audit_log copies too, records itself as one
-- event per tenant (counts, no values), and finds nothing the second time. (A pytest runs the
-- SQL and Python rules over the same texts and masks rows of every table.)
begin;
select plan(25);

select is(app.redact_card_text('transfer', '4242 4242 4242 4242'), '**** **** **** 4242', 'a card number in a transfer');
select is(app.redact_card_text('transfer', 'MBAN01002312140012'), 'MBAN01002312140012', 'a tracking key stays');
select is(app.redact_card_text('transfer', '4242424242424241'), '4242424242424241', '#867: 16 digits that are no card are a key, not a card');
select is(app.redact_card_text('card', '4242424242424241'), '************4241', 'any other method masks 16 digits or more');
select is(app.redact_card_text('transfer', '99 4242 4242 4242 4242'), '99 **** **** **** 4242', 'a stray number beside a card number does not hide it');
select is(app.redact_card_text('transfer', '012180001183592711'), '**************2711', 'a CLABE');
select is(app.redact_card_text('note', 'tarjeta 4242 4242 4242 4242 mesa 4'), 'tarjeta **** **** **** 4242 mesa 4', 'a note');
select is(app.redact_card_text('note', '2 cervezas, tel 3312345678'), '2 cervezas, tel 3312345678', 'an ordinary note stays');
select is(app.redact_card_text('note', null), null, 'nothing stays nothing');
select is(app.redact_card_json('{"note": "4242424242424242", "payments": [{"method": "card", "reference": "4242424242424241"}], "id": "1"}'),
          '{"note": "************4242", "payments": [{"method": "card", "reference": "************4241"}], "id": "1"}'::jsonb, 'a document');

select ok(app.is_mask_of('4242 4242', '**** 4242'), 'digits turned into * are a mask');
select ok(app.is_mask_of('4242', '4242'), 'no change is one too');
select ok(not app.is_mask_of('4242', '***'), 'not a shorter text');
select ok(not app.is_mask_of('4242', '4 42'), 'not other characters');
select ok(not app.is_mask_of('4 42', '4*42'), 'not a space turned into *');
select ok(not app.is_mask_of('****', '4242'), 'not a mask undone');
select ok(not app.is_mask_of(null, '****'), 'not from nothing');

-- the function the migration runs
insert into public.tenant (id, name) values ('aaaaaaaa-0000-7000-8000-0000000000c1', 'Tenant C');
insert into public.audit_log (id, tenant_id, actor_kind, action, entity_type, entity_id, before, after) values
  ('0a0d0000-0000-7000-8000-000000000001', 'aaaaaaaa-0000-7000-8000-0000000000c1', 'system', 'pos_order.push_merged', 'pos_order',
   '0de70000-0000-7000-8000-0000000000c1',
   '{"payments": [{"method": "transfer", "reference": "4242 4242 4242 4242"}]}',
   '{"note": "tarjeta 4242 4242 4242 4242", "payments": [{"method": "card", "reference": "4242"}]}');
select throws_ok($$select app.mask_stored_card_numbers()$$, '42501', 'audit_log is append-only',
                 'with the append-only trigger in place the function stops: it lifts nothing itself');
-- what the migration does by hand around its one call
alter table public.audit_log disable trigger audit_log_no_row_mutation;
select is((app.mask_stored_card_numbers() ->> 'audit_log')::int >= 1, true, 'the function says what it masked');
select is((select after from public.audit_log where id = '0a0d0000-0000-7000-8000-000000000001'),
          '{"note": "tarjeta **** **** **** 4242", "payments": [{"method": "card", "reference": "4242"}]}'::jsonb,
          'the audit copy is masked, the rest of it is not touched');
select is((select count(*) from public.audit_log where tenant_id = 'aaaaaaaa-0000-7000-8000-0000000000c1' and action = 'pos.card_numbers_masked'),
          1::bigint, 'and the masking is an event of its own');
select is(app.mask_stored_card_numbers(), '{}'::jsonb, 'a second run finds nothing');
alter table public.audit_log enable trigger audit_log_no_row_mutation;
select is((select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
           where c.relnamespace = 'public'::regnamespace and not t.tgisinternal and t.tgenabled <> 'O'
             and c.relname in ('audit_log', 'pos_order_event', 'pos_cash_movement', 'pos_payment', 'pos_order_line', 'expense')),
          0::bigint, 'no trigger of these tables is left disabled (what the migration lifted is back)');
select is(app.redact_card_text('note', '4242424242424242 100000003'), '**************** *****0003', 'masking goes on until nothing more is found');
select throws_ok($$update public.audit_log set action = 'x' where id = '0a0d0000-0000-7000-8000-000000000001'$$,
                 '42501', 'audit_log is append-only', 'the audit log is append-only again afterwards');

select * from finish();
rollback;
