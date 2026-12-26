-- #1618: the checks that share a dish (pos_order_line.share_check_ids,
-- migrations/20261226100000_pos_line_share_checks.sql). The push and the document carry them:
-- apps/api/tests/pos/test_line_share_checks_db.py. Rolled back.
begin;
select * from no_plan();

select has_column('public', 'pos_order_line', 'share_check_ids', 'a line has the checks that share it');
select col_type_is('public', 'pos_order_line', 'share_check_ids', 'uuid[]', 'kept as ids');
select col_not_null('public', 'pos_order_line', 'share_check_ids', 'empty, never null: no share');
select col_default_is('public', 'pos_order_line', 'share_check_ids', '{}'::uuid[], 'none by default');
select ok(
  exists (select 1 from pg_constraint c
          where c.conrelid = 'public.pos_order_line'::regclass
            and c.conname = 'pos_order_line_share_check_ids_valid'),
  'a share is two to twenty checks, its own among them'
);

select ok(
  pg_get_triggerdef((select t.oid from pg_trigger t
                     where t.tgrelid = 'public.pos_order_line'::regclass
                       and t.tgname = 'guard_fact_update')) like '%share_check_ids%',
  'a later push may change the checks that share a dish, like its check'
);
select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure)
    like '%''share_check_ids'', to_jsonb(l.share_check_ids)%',
  'the order document answers the checks that share a dish'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%share_check_ids = excluded.share_check_ids%',
  'a push stores and updates them'
);

select * from finish();
rollback;
