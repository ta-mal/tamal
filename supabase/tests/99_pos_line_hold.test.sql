-- #1714: a dish held back, "En espera" (pos_order_line.held and hold_changed_at,
-- migrations/20261227120000_pos_line_hold.sql). The push and the document carry them:
-- apps/api/tests/pos/test_line_hold_db.py. Rolled back.
begin;
select * from no_plan();

select has_column('public', 'pos_order_line', 'held', 'a line says whether the waiter holds it');
select col_type_is('public', 'pos_order_line', 'held', 'boolean', 'yes or no');
select col_not_null('public', 'pos_order_line', 'held', 'never null');
select col_default_is('public', 'pos_order_line', 'held', 'false', 'not held by default');
select has_column('public', 'pos_order_line', 'hold_changed_at', 'and its own clock');
select col_type_is('public', 'pos_order_line', 'hold_changed_at', 'timestamp with time zone', 'an instant');

select ok(
  pg_get_triggerdef((select t.oid from pg_trigger t
                     where t.tgrelid = 'public.pos_order_line'::regclass
                       and t.tgname = 'guard_fact_update')) like '%held,hold_changed_at%',
  'a later push may change the hold, like the check of a line'
);
select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure)
    like '%''held'', l.held%',
  'the order document answers the hold'
);
select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure)
    like '%''hold'', l.hold_changed_at%',
  'and its clock'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%held = excluded.held, hold_changed_at = excluded.hold_changed_at%',
  'a push stores and updates them'
);

select * from finish();
rollback;
