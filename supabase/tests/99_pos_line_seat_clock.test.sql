-- TM-2295: a dish moved to another seat (pos_order_line.seat may change, with its clock
-- seat_changed_at, migrations/20270101235000_pos_line_seat_clock.sql). The push and the document
-- carry them: apps/api/tests/pos/test_seat_move_db.py. Rolled back.
begin;
select * from no_plan();

select has_column('public', 'pos_order_line', 'seat_changed_at', 'a line has the clock of its seat');
select col_type_is('public', 'pos_order_line', 'seat_changed_at', 'timestamp with time zone', 'an instant');
select col_is_null('public', 'pos_order_line', 'seat_changed_at', 'null: as created');

select ok(
  pg_get_triggerdef((select t.oid from pg_trigger t
                     where t.tgrelid = 'public.pos_order_line'::regclass
                       and t.tgname = 'guard_fact_update')) like '%check_id,seat,seat_changed_at,%',
  'a later push may change the seat, like the check of a line'
);
select ok(
  pg_get_triggerdef((select t.oid from pg_trigger t
                     where t.tgrelid = 'public.pos_order_line'::regclass
                       and t.tgname = 'guard_fact_update')) like '%held,hold_changed_at%',
  'and the hold still may'
);
select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure)
    like '%''seat'', l.seat_changed_at%',
  'the order document answers the seat''s clock'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%seat = excluded.seat, seat_changed_at = excluded.seat_changed_at%',
  'a push stores and updates them'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%(j -> ''changed_at'' ->> ''seat'')::timestamptz%',
  'a new line keeps the clock it came with'
);

select * from finish();
rollback;
